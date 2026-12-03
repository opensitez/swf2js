import { runInNewContext } from 'node:vm';
import { expect, it } from 'vitest';
import { AVM2_RUNTIME_STUB } from '../runtime/avm2-runtime.js';
import { SWFLIB_SOURCE } from '../runtime/index.js';
import { transpileAvm2 } from '../transpiler/avm2/avm2-transpiler.js';
import { DiagnosticsCollector } from '../util/diagnostics.js';

function buildE4XAbc(withDefaults = false) {
  const bytes = [16, 0, 46, 0];
  const u30 = value => bytes.push(value);
  const namespaceQName = withDefaults ? 14 : 10;
  const methods = [
    ['plain', 1, [0xd1, 0x66, 3, 0x48]],
    ['scoped', 1, [0xd1, 0x66, 4, 0x48]],
    ['all', 1, [0xd1, 0x66, 5, 0x48]],
    ['setScoped', 2, [0xd1, 0xd2, 0x61, 4, 0x47]],
    ['deleteScoped', 1, [0xd1, 0x6a, 4, 0x48]],
    ['descendantAttributes', 1, [0xd1, 0x59, 5, 0x48]],
    ['descendantItems', 1, [0xd1, 0x59, 6, 0x48]],
    ['lateAttribute', 3, [0xd1, 0xd2, 0xd3, 0x66, 7, 0x48]],
    ['lateChildren', 2, [0xd1, 0xd2, 0x66, 9, 0x48]],
    ['lateSet', 3, [0xd1, 0xd2, 0xd3, 0x61, 8, 0x47]],
    ['nodeNamespace', 1, [0xd1, 0x46, namespaceQName, 0, 0x48]],
    ['lookupNamespace', 2, [0xd1, 0xd2, 0x46, namespaceQName, 1, 0x48]],
    ['namespaceDeclarations', 1, [0xd1, 0x46, namespaceQName + 2, 0, 0x48]],
    ['inScopeNamespaces', 1, [0xd1, 0x46, namespaceQName + 3, 0, 0x48]],
    ['addNamespace', 2, [0xd1, 0xd2, 0x46, namespaceQName + 4, 1, 0x48]],
    ['removeNamespace', 2, [0xd1, 0xd2, 0x46, namespaceQName + 5, 1, 0x48]],
    ['lookupNamespacedChild', 3, [
      0xd1, 0xd1, 0xd2, 0x46, namespaceQName, 1, 0xd3, 0x66, namespaceQName + 1, 0x48,
    ]],
  ];
  if (withDefaults) {
    methods.push(
      ['declaredDefault', 1, [0xd1, 0x66, 10, 0x48]],
      ['literalDefault', 1, [0x06, 3, 0xd1, 0x66, 10, 0x48], 0x40],
      ['lateDefault', 2, [0xd2, 0x07, 0xd1, 0x66, 10, 0x48], 0x40],
      ['defaultQName', 1, [0x60, 12, 0xd1, 0x42, 1, 0x48]],
      ['constructXML', 1, [0x60, 11, 0xd1, 0x42, 1, 0x48]],
      ['callXML', 1, [0x60, 11, 0x20, 0xd1, 0x41, 1, 0x48]],
      ['constructList', 1, [0x60, 13, 0xd1, 0x42, 1, 0x48]],
      ['descendantsDefault', 1, [0xd1, 0x59, 10, 0x48]],
      ['setDefaultChild', 2, [0xd1, 0xd2, 0x61, 10, 0x47]],
      ['deleteDefaultChild', 1, [0xd1, 0x6a, 10, 0x48]],
    );
    methods.push(['captureDefault', 1, [0x06, 3, 0x40, methods.length + 3, 0xd1, 0x07, 0x48], 0x40]);
  }
  const extraMethods = withDefaults ? [
    [1, [0xd1, 0x66, 10, 0x48]],
    [0, [0x06, 3, 0xd0, 0x30, 0x60, 2, 0x58, 0, 0x29, 0x47], 0x40],
  ] : [];
  const namespaceString = withDefaults ? 9 : 6;
  const strings = ['Fixture', 'Object', 'urn:product', 'id', 'item', ...(withDefaults ? ['XML', 'QName', 'XMLList'] : []),
    'namespace', 'http://adobe.com/AS3/2006/builtin', 'namespaceDeclarations', 'inScopeNamespaces', 'addNamespace', 'removeNamespace',
    ...methods.map(([name]) => name)];
  u30(0); u30(0); u30(0);
  u30(strings.length + 1);
  for (const name of strings) {
    const encoded = new TextEncoder().encode(name);
    u30(encoded.length); bytes.push(...encoded);
  }
  u30(4); bytes.push(0x16); u30(0); bytes.push(0x08); u30(3);
  bytes.push(0x08); u30(namespaceString + 1); // AS3 builtin namespace
  u30(2); u30(2); u30(1); u30(2); // public and product namespace set
  const methodQName = namespaceQName + 6;
  u30(methodQName + methods.length);
  const qname = (kind, ns, name) => { bytes.push(kind); u30(ns); u30(name); };
  qname(7, 1, 1); qname(7, 1, 2);
  qname(0x0d, 1, 4); // @id
  qname(0x0d, 2, 4); // @product::id
  qname(0x0d, 0, 0); // @*::*
  qname(7, 2, 5); // product::item
  bytes.push(0x12); // RTQNameLA, runtime namespace and local name
  bytes.push(0x10); u30(4); // RTQNameA id, runtime namespace
  bytes.push(0x1b); u30(1); // MultinameL, runtime local name
  if (withDefaults) { qname(7, 1, 5); qname(7, 1, 6); qname(7, 1, 7); qname(7, 1, 8); }
  qname(7, 3, namespaceString);
  bytes.push(0x11); // RTQNameL, runtime namespace and local name
  qname(7, 3, namespaceString + 2);
  qname(7, 3, namespaceString + 3);
  qname(7, 3, namespaceString + 4);
  qname(7, 3, namespaceString + 5);
  methods.forEach((_, index) => qname(7, 1, index + namespaceString + 6));

  u30(methods.length + extraMethods.length + 2);
  for (const [params, flags = 0] of [[0], [0],
    ...methods.map(([, params, , flags]) => [params, flags]),
    ...extraMethods.map(([params, , flags]) => [params, flags])]) {
    u30(params); u30(0);
    for (let i = 0; i < params; i++) u30(0);
    u30(0); bytes.push(flags);
  }
  u30(0); // metadata
  u30(1); u30(1); u30(2); bytes.push(0); u30(0); u30(0); // single class
  u30(methods.length);
  methods.forEach((_, index) => { u30(index + methodQName); bytes.push(1); u30(0); u30(index + 2); });
  u30(1); u30(0); u30(Number(withDefaults)); // cinit, static traits, scripts
  if (withDefaults) {
    u30(methods.length + 3); u30(1);
    u30(1); bytes.push(4); u30(1); u30(0); // script exports Fixture
  }
  u30(methods.length + extraMethods.length + 1);
  const body = (index, params, code) => {
    u30(index); u30(4); u30(params + 1); u30(0); u30(0); u30(code.length);
    bytes.push(...code); u30(0); u30(0);
  };
  body(0, 0, [0x47]);
  methods.forEach(([, params, code], index) => body(index + 2, params, code));
  extraMethods.forEach(([params, code], index) => body(index + methods.length + 2, params, code));
  return Uint8Array.from(bytes);
}

const product = 'urn:product';
const attribute = (namespaceURI, localName, value) => ({ nodeType: 2, namespaceURI, localName, value });
function element(namespaceURI, localName, attributes, childNodes = []) {
  return {
    nodeType: 1, namespaceURI, localName, attributes, childNodes,
    lookupPrefix(uri) { return uri === product ? 'p' : null; },
    setAttributeNS(uri, name, value) {
      const [first, second] = name.split(':');
      const localName = second ?? first;
      this.attributes = this.attributes.filter(attr => attr.namespaceURI !== uri || attr.localName !== localName);
      this.attributes.push({ ...attribute(uri, localName, value), prefix: second ? first : null });
    },
    removeAttributeNode(node) { this.attributes.splice(this.attributes.indexOf(node), 1); },
    ownerDocument: { createElementNS(uri, name) { return element(uri, name, []); } },
    appendChild(node) { this.childNodes.push(node); },
    removeChild(node) { this.childNodes.splice(this.childNodes.indexOf(node), 1); },
  };
}

it('executes AVM2 E4X attribute and descendant selectors by namespace URI', () => {
  const documentElement = element(null, 'root', [
    attribute('http://www.w3.org/2000/xmlns/', 'p', product),
    attribute(null, 'id', 'public'),
    attribute(product, 'id', 'scoped'),
  ], [
    element(product, 'item', [attribute(product, 'id', 'child')]),
    element(null, 'item', [attribute(null, 'id', 'other')]),
  ]);
  class DOMParser {
    parseFromString() { return { documentElement }; }
  }

  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(buildE4XAbc(), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  const { fixture, xml, Namespace, QName, XMLList } = runInNewContext(`${SWFLIB_SOURCE}
    ${AVM2_RUNTIME_STUB}
    ${js}
    ({
      fixture: new Fixture(), xml: new (_getlex('XML'))('<root/>'),
      Namespace: _getlex('Namespace'), QName: _getlex('QName'), XMLList: _getlex('XMLList'),
    });
  `, { DOMParser });
  const strings = list => Array.from({ length: list.length() }, (_, index) => String(list[index]));
  const ns = new Namespace(product);

  expect(fixture.plain(xml)).toBeInstanceOf(XMLList);
  expect(strings(fixture.plain(xml))).toEqual(['public']);
  expect(strings(fixture.scoped(xml))).toEqual(['scoped']);
  expect(strings(fixture.all(xml))).toEqual(['public', 'scoped']);
  expect(strings(fixture.lateAttribute(xml, ns, 'id'))).toEqual(['scoped']);
  expect(strings(fixture.lateAttribute(xml, Namespace(), new QName(null, 'id')))).toEqual(['public', 'scoped']);
  expect(strings(fixture.descendantAttributes(xml))).toEqual(['public', 'scoped', 'child', 'other']);
  expect(fixture.descendantItems(xml).length()).toBe(1);
  const children = fixture.lateChildren(xml, '*');
  expect(children.length()).toBe(2);
  expect(strings(fixture.all(children))).toEqual(['child', 'other']);
  expect(() => fixture.setScoped(children, 'invalid')).toThrow(/multi-item XMLList/);

  fixture.setScoped(xml, 'updated');
  expect(strings(fixture.scoped(xml))).toEqual(['updated']);
  expect(fixture.deleteScoped(xml)).toBe(true);
  expect(fixture.scoped(xml).length()).toBe(0);
  expect(strings(fixture.plain(xml))).toEqual(['public']);
  fixture.lateSet(xml, ns, 'recreated');
  expect(strings(fixture.scoped(xml))).toEqual(['recreated']);
  expect(fixture.deleteScoped(children)).toBe(true);
  expect(strings(fixture.all(children))).toEqual(['other']);
  expect(strings(fixture.scoped(xml))).toEqual(['recreated']);
});

it('uses dxns values for element selection, XML creation, and lexical closures', () => {
  const root = element(null, 'root', [attribute(null, 'id', 'unchanged')], [
    element(product, 'item', []), element('urn:local', 'item', []), element(null, 'item', []),
  ]);
  const parsed = [];
  class DOMParser {
    parseFromString(source) {
      parsed.push(source);
      if (source.startsWith('<swoof-xml xmlns="urn:product">')) {
        const created = element(product, 'created', [], [element(product, 'item', [])]);
        const content = source.includes('<xml-list>') ? element(product, 'xml-list', [], [created]) : created;
        return { documentElement: element(product, 'swoof-xml', [], [content]) };
      }
      return { documentElement: root };
    }
  }
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(buildE4XAbc(true), diagnostics);
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);
  const { fixture, xml } = runInNewContext(`${SWFLIB_SOURCE}\n${AVM2_RUNTIME_STUB}\n${js}
    _runAvm2Initializers();
    ({ fixture: new Fixture(), xml: new (_getlex('XML'))('<root/>') });
  `, { DOMParser });
  const uri = list => list[0]._xmlNode.namespaceURI;

  expect(uri(fixture.declaredDefault(xml))).toBe(product);
  expect(uri(fixture.literalDefault(xml))).toBe(product);
  expect(uri(fixture.lateDefault(xml, 'urn:local'))).toBe('urn:local');
  expect(uri(fixture.lateDefault(xml, ''))).toBeNull();
  expect(uri(fixture.lateChildren(xml, 'item'))).toBe(product);
  expect(uri(fixture.descendantsDefault(xml))).toBe(product);
  expect(uri(fixture.declaredDefault(xml))).toBe(product);
  expect(uri(fixture.captureDefault('urn:local')(xml))).toBe(product);
  expect(String(fixture.plain(xml)[0])).toBe('unchanged');
  const object = { item: 'public JS property' };
  expect(fixture.literalDefault(object)).toBe('public JS property');
  fixture.setDefaultChild(object, 'changed JS property');
  expect(object.item).toBe('changed JS property');
  expect(fixture.deleteDefaultChild(object)).toBe(true);
  expect('item' in object).toBe(false);
  expect(fixture.defaultQName('item').uri).toBe(product);
  expect(uri(fixture.declaredDefault(fixture.constructXML('<created><item/></created>')))).toBe(product);
  expect(uri(fixture.declaredDefault(fixture.callXML('<created><item/></created>')))).toBe(product);
  expect(uri(fixture.constructList('<created/>'))).toBe(product);
  expect(parsed).toContain('<swoof-xml xmlns="urn:product"><created><item/></created></swoof-xml>');

  expect(fixture.deleteDefaultChild(xml)).toBe(true);
  expect(fixture.declaredDefault(xml).length()).toBe(0);
  expect(uri(fixture.lateDefault(xml, 'urn:local'))).toBe('urn:local');
  fixture.setDefaultChild(xml, 'new');
  expect(uri(fixture.declaredDefault(xml))).toBe(product);
  expect(String(fixture.declaredDefault(xml)[0])).toBe('new');
  fixture.setDefaultChild(xml, 'updated');
  expect(String(fixture.declaredDefault(xml)[0])).toBe('updated');
});

it('returns XML Namespace values that can drive a compiled RTQNameL selector', () => {
  const xmlns = 'http://www.w3.org/2000/xmlns/';
  const declaration = (prefix, uri) => ({ ...attribute(xmlns, prefix || 'xmlns', uri), prefix: prefix ? 'xmlns' : null });
  const textNode = { nodeType: 3, textContent: 'content' };
  const item = { ...element(product, 'item', [], [textNode]), prefix: 'p' };
  const nested = element('urn:shared', 'nested', [declaration('p', 'urn:nested'), declaration('q', 'urn:shared'),
    declaration('', 'urn:shared')]);
  const documentElement = element('urn:default', 'root', [
    declaration('p', product), declaration('', 'urn:default'), declaration('q', 'urn:shared'),
    attribute(product, 'id', 'product-id'),
    declaration('stamp', 'urn:stamp'), { ...attribute('urn:stamp', 'id', 'stamp-id'), prefix: 'stamp' },
  ], [item, nested]);
  item.parentNode = nested.parentNode = documentElement;
  textNode.parentNode = item;
  class DOMParser {
    parseFromString(source) { return { documentElement: source === '<empty/>' ? element(null, 'empty', []) : documentElement }; }
  }
  const diagnostics = new DiagnosticsCollector();
  const js = transpileAvm2(buildE4XAbc(), diagnostics);
  const { fixture, xml, empty, Namespace, XMLList } = runInNewContext(`${SWFLIB_SOURCE}
    ${AVM2_RUNTIME_STUB}
    ${js}
    ({ fixture: new Fixture(), xml: new (_getlex('XML'))('<root/>'), empty: new (_getlex('XML'))('<empty/>'),
      Namespace: _getlex('Namespace'), XMLList: _getlex('XMLList') });
  `, { DOMParser });
  expect(diagnostics.errors()).toEqual([]);
  expect(diagnostics.warnings()).toEqual([]);

  const own = fixture.nodeNamespace(xml);
  expect(own).toBeInstanceOf(Namespace);
  expect(own).toMatchObject({ prefix: '', uri: 'urn:default' });
  expect(fixture.lookupNamespace(xml, '')).toMatchObject({ prefix: '', uri: 'urn:default' });
  expect(fixture.lookupNamespace(xml, 'missing')).toBeUndefined();

  const selected = fixture.lookupNamespacedChild(xml, 'p', 'item');
  expect(selected.length()).toBe(1);
  expect(fixture.nodeNamespace(selected)).toMatchObject({ prefix: 'p', uri: product });
  expect(fixture.lookupNamespace(selected, 'p')).toMatchObject({ prefix: 'p', uri: product });
  expect(fixture.lookupNamespace(xml.children()[1], 'p')).toMatchObject({ prefix: 'p', uri: 'urn:nested' });
  expect(fixture.nodeNamespace(selected[0].children()[0])).toBeNull();
  expect(() => fixture.nodeNamespace(new XMLList())).toThrow(/exactly one item/);
  expect(() => fixture.nodeNamespace(xml.children())).toThrow(/exactly one item/);

  const pairs = namespaces => Array.from(namespaces, ns => {
    expect(ns).toBeInstanceOf(Namespace);
    return [ns.prefix, ns.uri];
  });
  const declarations = fixture.namespaceDeclarations(xml);
  expect(String(fixture.lateAttribute(xml, declarations[0], 'id')[0])).toBe('product-id');
  expect(pairs(fixture.inScopeNamespaces(empty))).toEqual([['', '']]);
  expect(pairs(declarations)).toEqual([
    ['p', product], ['', 'urn:default'], ['q', 'urn:shared'], ['stamp', 'urn:stamp'],
  ]);
  expect(pairs(fixture.namespaceDeclarations(selected))).toEqual([]);
  expect(pairs(fixture.inScopeNamespaces(selected))).toEqual([
    ['p', product], ['', 'urn:default'], ['q', 'urn:shared'], ['stamp', 'urn:stamp'],
  ]);
  const nestedValue = xml.children()[1];
  expect(pairs(fixture.namespaceDeclarations(nestedValue))).toEqual([['p', 'urn:nested']]);
  expect(pairs(fixture.inScopeNamespaces(nestedValue))).toEqual([
    ['p', 'urn:nested'], ['q', 'urn:shared'], ['', 'urn:shared'], ['stamp', 'urn:stamp'],
  ]);
  expect(() => fixture.inScopeNamespaces(xml.children())).toThrow(/exactly one item/);

  const unused = new Namespace('unused', 'urn:unused');
  expect(fixture.addNamespace(xml, unused)).toBe(xml);
  expect(fixture.lookupNamespace(xml, 'unused')).toMatchObject({ prefix: 'unused', uri: 'urn:unused' });
  expect(fixture.addNamespace(selected, unused)).toBe(selected[0]);
  fixture.addNamespace(xml, new Namespace('other', 'urn:unused'));
  expect(fixture.removeNamespace(xml, 'urn:unused')).toBe(xml);
  expect(fixture.lookupNamespace(selected, 'unused')).toBeUndefined();
  expect(fixture.lookupNamespace(xml, 'other').uri).toBe('urn:unused');

  const required = fixture.lookupNamespace(xml, 'p');
  expect(fixture.removeNamespace(xml, required)).toBe(xml);
  expect(fixture.lookupNamespacedChild(xml, 'p', 'item').length()).toBe(1);
  fixture.addNamespace(xml, new Namespace('p', 'urn:conflict'));
  expect(fixture.lookupNamespace(xml, 'p').uri).toBe(product);
  expect(fixture.removeNamespace(selected, required)).toBe(selected[0]);
  fixture.removeNamespace(xml, 'urn:stamp');
  expect(fixture.lookupNamespace(xml, 'stamp').uri).toBe('urn:stamp');
  expect(fixture.addNamespace(xml, 'urn:unspecified')).toBe(xml);
  expect(fixture.namespaceDeclarations(xml).some(ns => ns.uri === 'urn:unspecified')).toBe(false);
  expect(() => fixture.removeNamespace(xml.children(), unused)).toThrow(/exactly one item/);
});
