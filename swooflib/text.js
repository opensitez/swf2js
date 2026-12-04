import { DisplayObject, DisplayObjectContainer, displayBoundsInTarget, isStageDescendant } from './display.js';
import { EventDispatcher } from './events.js';
import { Point, Rectangle, Vector } from './geom.js';
import { global } from './host.js';
import { applySuper } from './inherit.js';
import { textLineMark } from './marks.js';
import { asUint } from './system.js';

/** flash.text.TextFormatAlign. Values are the strings TextFormat.align stores. */
export class TextFormatAlign {
  static LEFT = 'left';
  static CENTER = 'center';
  static RIGHT = 'right';
  static JUSTIFY = 'justify';
  static START = 'start';
  static END = 'end';
}

const registeredFonts = [];

/**
 * flash.text.Font. Embedded font classes, such as QWOP's GS1, extend this.
 * Glyph outlines and DefineFont4 faces stay in the movie font lookup; this is
 * the ActionScript class those subclasses and Font.registerFont use.
 */
export class Font {
  static registerFont(fontClass) {
    if (typeof fontClass === 'function' && !registeredFonts.includes(fontClass)) registeredFonts.push(fontClass);
  }

  static enumerateFonts() {
    return registeredFonts.map(fontClass => new fontClass());
  }

  get fontName() { return this._swoofFontName || ''; }
  get fontStyle() { return this._swoofFontStyle || 'regular'; }
  get fontType() { return this._swoofFontType || 'embedded'; }

  hasGlyphs(text) {
    text = String(text ?? '');
    const glyphs = this._swoofGlyphs;
    if (!glyphs) return true;
    for (let i = 0; i < text.length; i++) {
      const code = text.codePointAt(i);
      if (!glyphs.has(code)) return false;
      if (code > 0xffff) i++;
    }
    return true;
  }
}

export class TextFormat {
  constructor(font, size, color, bold, italic, underline, url, target, align, leftMargin, rightMargin, indent, leading) {
    this.font = font || null;
    this.size = size == null ? null : size;
    this.color = color == null ? null : color;
    this.bold = bold == null ? null : !!bold;
    this.italic = italic == null ? null : !!italic;
    this.underline = underline == null ? null : !!underline;
    this.url = url || null;
    this.target = target || null;
    this.align = align || null;
    this.leftMargin = leftMargin == null ? null : leftMargin;
    this.rightMargin = rightMargin == null ? null : rightMargin;
    this.indent = indent == null ? null : indent;
    this.leading = leading == null ? null : leading;
    this.letterSpacing = null;
    this.kerning = null;
    this.tabStops = null;
    this.bullet = null;
  }

  clone() {
    var t = new TextFormat(this.font, this.size, this.color, this.bold, this.italic, this.underline,
      this.url, this.target, this.align, this.leftMargin, this.rightMargin, this.indent, this.leading);
    t.letterSpacing = this.letterSpacing;
    t.kerning = this.kerning;
    return t;
  }
}

export class StyleSheet extends EventDispatcher {
  constructor() {
    super();
    this._styles = new Map();
    this._revision = 0;
  }

  get styleNames() { return Array.from(this._styles.keys()); }

  clear() {
    this._styles.clear();
    this._revision++;
  }

  getStyle(name) {
    var style = this._styles.get(String(name));
    return style ? { ...style } : null;
  }

  setStyle(name, style) {
    name = String(name);
    if (style == null) this._styles.delete(name);
    else this._styles.set(name, { ...style });
    this._revision++;
  }

  parseCSS(source) {
    this._parseCSSRules(source);
  }

  _parseCSSRules(source) {
    var css = String(source ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    var rule = /([^{}]+)\{([^{}]*)\}/g, match;
    var consumed = 0, valid = true;
    while ((match = rule.exec(css))) {
      if (css.slice(consumed, match.index).trim()) valid = false;
      consumed = rule.lastIndex;
      var declarations = Object.create(null);
      for (var part of match[2].split(';')) {
        var property = /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i.exec(part);
        if (property && property[2]) {
          var name = property[1].toLowerCase().replace(/-([a-z])/g, function (_, c) { return c.toUpperCase(); });
          declarations[name] = property[2];
        }
      }
      for (var selector of match[1].split(',')) {
        selector = selector.trim();
        if (/^\.?[a-z_][\w-]*$/i.test(selector)) {
          this._styles.set(selector, { ...this._styles.get(selector), ...declarations });
        }
      }
    }
    this._revision++;
    return valid && !css.slice(consumed).trim();
  }

  transform(style) {
    var format = new TextFormat();
    if (!style) return format;
    if (typeof style.fontFamily === 'string') {
      var font = style.fontFamily.split(',')[0].trim().replace(/^(['"])(.*)\1$/, '$2');
      var deviceFonts = { mono: '_typewriter', 'sans-serif': '_sans', serif: '_serif' };
      format.font = Object.hasOwn(deviceFonts, font) ? deviceFonts[font] : (font || null);
    }
    if (typeof style.color === 'string' && /^#[0-9a-f]{6}$/i.test(style.color)) {
      format.color = parseInt(style.color.slice(1), 16);
    }
    var size = parseFloat(style.fontSize);
    if (Number.isFinite(size) && size > 0) format.size = size;
    if (style.fontWeight === 'bold' || style.fontWeight === 'normal') format.bold = style.fontWeight === 'bold';
    if (style.fontStyle === 'italic' || style.fontStyle === 'normal') format.italic = style.fontStyle === 'italic';
    if (style.textDecoration === 'underline' || style.textDecoration === 'none') format.underline = style.textDecoration === 'underline';
    if (style.kerning === 'true' || style.kerning === 'false') format.kerning = style.kerning === 'true';
    if (['left', 'center', 'right', 'justify'].includes(style.textAlign)) format.align = style.textAlign;
    for (var [property, key] of [['leftMargin', 'marginLeft'], ['rightMargin', 'marginRight'],
      ['indent', 'textIndent'], ['leading', 'leading'], ['letterSpacing', 'letterSpacing']]) {
      var value = parseFloat(style[key]);
      if (Number.isFinite(value)) format[property] = value;
    }
    return format;
  }
}
Object.defineProperty(StyleSheet, '__swoofQualifiedName', { value: 'flash.text.StyleSheet' });

export function textEngineEnum(name, constants) {
  class Enum {}
  Object.defineProperty(Enum, 'name', { value: name, configurable: true });
  for (const [key, value] of Object.entries(constants)) {
    Object.defineProperty(Enum, key, { value, enumerable: true, writable: false, configurable: false });
  }
  return Enum;
}

export var textEngine = {
  LineJustification: textEngineEnum('LineJustification', { UNJUSTIFIED: 'unjustified', ALL_BUT_LAST: 'allButLast',
    ALL_BUT_MANDATORY_BREAK: 'allButMandatoryBreak', ALL_INCLUDING_LAST: 'allIncludingLast' }),
  JustificationStyle: textEngineEnum('JustificationStyle', { PUSH_IN_KINSOKU: 'pushInKinsoku',
    PUSH_OUT_ONLY: 'pushOutOnly', PRIORITIZE_LEAST_ADJUSTMENT: 'prioritizeLeastAdjustment' }),
  TabAlignment: textEngineEnum('TabAlignment', { START: 'start', CENTER: 'center', END: 'end', DECIMAL: 'decimal' }),
  TextLineValidity: textEngineEnum('TextLineValidity', { VALID: 'valid', INVALID: 'invalid', POSSIBLY_INVALID: 'possiblyInvalid', STATIC: 'static' }),
  TextLineCreationResult: textEngineEnum('TextLineCreationResult', { SUCCESS: 'success', COMPLETE: 'complete',
    EMERGENCY: 'emergency', INSUFFICIENT_WIDTH: 'insufficientWidth' }),
  FontWeight: textEngineEnum('FontWeight', { NORMAL: 'normal', BOLD: 'bold' }),
  FontPosture: textEngineEnum('FontPosture', { NORMAL: 'normal', ITALIC: 'italic' }),
  FontLookup: textEngineEnum('FontLookup', { DEVICE: 'device', EMBEDDED_CFF: 'embeddedCFF' }),
  RenderingMode: textEngineEnum('RenderingMode', { NORMAL: 'normal', CFF: 'cff' }),
  CFFHinting: textEngineEnum('CFFHinting', { NONE: 'none', HORIZONTAL_STEM: 'horizontalStem' }),
  TextRotation: textEngineEnum('TextRotation', { AUTO: 'auto', ROTATE_0: 'rotate0', ROTATE_90: 'rotate90',
    ROTATE_180: 'rotate180', ROTATE_270: 'rotate270' }),
  TextBaseline: textEngineEnum('TextBaseline', { ASCENT: 'ascent', DESCENT: 'descent', ROMAN: 'roman',
    IDEOGRAPHIC_TOP: 'ideographicTop', IDEOGRAPHIC_CENTER: 'ideographicCenter',
    IDEOGRAPHIC_BOTTOM: 'ideographicBottom', USE_DOMINANT_BASELINE: 'useDominantBaseline' }),
  Kerning: textEngineEnum('Kerning', { AUTO: 'auto', ON: 'on', OFF: 'off' }),
  BreakOpportunity: textEngineEnum('BreakOpportunity', { AUTO: 'auto', ALL: 'all', ANY: 'any', NONE: 'none' }),
  DigitCase: textEngineEnum('DigitCase', { DEFAULT: 'default', LINING: 'lining', OLD_STYLE: 'oldStyle' }),
  DigitWidth: textEngineEnum('DigitWidth', { DEFAULT: 'default', PROPORTIONAL: 'proportional', TABULAR: 'tabular' }),
  LigatureLevel: textEngineEnum('LigatureLevel', { NONE: 'none', MINIMUM: 'minimum', COMMON: 'common',
    UNCOMMON: 'uncommon', EXOTIC: 'exotic' }),
  TypographicCase: textEngineEnum('TypographicCase', { DEFAULT: 'default', CAPS: 'caps', CAPS_AND_SMALL_CAPS: 'capsAndSmallCaps',
    SMALL_CAPS: 'smallCaps', LOWERCASE: 'lowercase', UPPERCASE: 'uppercase', TITLE: 'title' }),
};
for (var [engineName, engineType] of Object.entries(textEngine)) {
  Object.defineProperty(engineType, '__swoofQualifiedName', { value: 'flash.text.engine.' + engineName });
}

export function textEngineError(name, message) {
  var error = new Error(message);
  error.name = name;
  return error;
}

export function enumValue(type) {
  var values = Object.values(type);
  return function (value) {
    var name = textEngineString(value);
    if (!values.includes(name)) throw textEngineError('ArgumentError', 'Invalid ' + type.name + ' value');
    return name;
  };
}

export function textEngineString(value) { return value == null ? null : String(value); }
export function textEngineFontSize(value) {
  var size = Number(value);
  if (size < 0) throw textEngineError('ArgumentError', 'ElementFormat.fontSize must be non-negative');
  return size;
}
export function formatFontDescription(value) {
  if (value == null) return new FontDescription();
  if (!(value instanceof FontDescription)) throw new TypeError('ElementFormat.fontDescription must be a FontDescription');
  return value;
}

export var fontDescriptionFields = [
  ['fontName', '_serif', textEngineString],
  ['fontWeight', 'normal', enumValue(textEngine.FontWeight)],
  ['fontPosture', 'normal', enumValue(textEngine.FontPosture)],
  ['fontLookup', 'device', enumValue(textEngine.FontLookup)],
  ['renderingMode', 'cff', enumValue(textEngine.RenderingMode)],
  ['cffHinting', 'horizontalStem', enumValue(textEngine.CFFHinting)],
];
export var elementFormatFields = [
  ['fontDescription', null, formatFontDescription],
  ['fontSize', 12, textEngineFontSize],
  ['color', 0, asUint],
  ['alpha', 1, Number],
  ['textRotation', 'auto', enumValue(textEngine.TextRotation)],
  ['dominantBaseline', 'roman', enumValue(textEngine.TextBaseline)],
  ['alignmentBaseline', 'useDominantBaseline', enumValue(textEngine.TextBaseline)],
  ['baselineShift', 0, Number],
  ['kerning', 'on', enumValue(textEngine.Kerning)],
  ['trackingRight', 0, Number],
  ['trackingLeft', 0, Number],
  ['locale', 'en', textEngineString],
  ['breakOpportunity', 'auto', enumValue(textEngine.BreakOpportunity)],
  ['digitCase', 'default', enumValue(textEngine.DigitCase)],
  ['digitWidth', 'default', enumValue(textEngine.DigitWidth)],
  ['ligatureLevel', 'common', enumValue(textEngine.LigatureLevel)],
  ['typographicCase', 'default', enumValue(textEngine.TypographicCase)],
];
export var fontDescriptionState = new WeakMap();
export var elementFormatState = new WeakMap();

export function initializeTextEngineValue(receiver, state, fields, args) {
  var values = { locked: false };
  for (var i = 0; i < fields.length; i++) {
    var [name, initial, normalize] = fields[i];
    values[name] = normalize(args[i] === undefined ? initial : args[i]);
  }
  state.set(receiver, values);
  return values;
}

export function defineTextEngineValue(Type, state, fields) {
  for (const [name, , normalize] of [...fields, ['locked', false, Boolean]]) {
    Object.defineProperty(Type.prototype, name, {
      get: function () { return state.get(this)[name]; },
      set: function (value) {
        var values = state.get(this);
        if (values.locked) throw textEngineError('IllegalOperationError', Type.name + ' is locked');
        var next = normalize(value);
        if (name === 'fontDescription') fontDescriptionState.get(next).locked = true;
        values[name] = next;
      },
    });
  }
}

export class FontDescription {
  constructor(...args) {
    initializeTextEngineValue(this, fontDescriptionState, fontDescriptionFields, args);
  }

  clone() {
    var values = fontDescriptionState.get(this);
    return new FontDescription(...fontDescriptionFields.map(function ([name]) { return values[name]; }));
  }
}
defineTextEngineValue(FontDescription, fontDescriptionState, fontDescriptionFields);

export class ElementFormat {
  constructor(...args) {
    var values = initializeTextEngineValue(this, elementFormatState, elementFormatFields, args);
    fontDescriptionState.get(values.fontDescription).locked = true;
  }

  clone() {
    var values = elementFormatState.get(this);
    return new ElementFormat(...elementFormatFields.map(function ([name]) { return values[name]; }));
  }
}
defineTextEngineValue(ElementFormat, elementFormatState, elementFormatFields);

export function createMovieFontLookup(assets, loaded) {
  var names = new Map();
  var cffFaces = [];
  for (var asset of assets) {
    if (asset.type !== 'font' || asset.fontVersion !== 4 || !asset.fontName || !asset.family) continue;
    var faces = names.get(asset.fontName);
    if (!faces) names.set(asset.fontName, faces = []);
    faces.push(asset);
    cffFaces.push(asset);
  }
  function ready(face) { return loaded?.[face.id]?.family === face.family; }
  function findCffFont(name, weight, posture, requireReady) {
    return names.get(name)?.find(function (face) {
      return (face.bold ? 'bold' : 'normal') === weight && (face.italic ? 'italic' : 'normal') === posture &&
        (!requireReady || ready(face));
    });
  }
  var fontWeight = enumValue(textEngine.FontWeight), fontPosture = enumValue(textEngine.FontPosture);
  return {
    findCffFont: findCffFont,
    readyCount: function () {
      return cffFaces.reduce(function (count, face) { return count + Number(ready(face)); }, 0);
    },
    findReadyCffFont: function (name, weight, posture) {
      return findCffFont(name, weight, posture, true)?.family ?? null;
    },
    isFontCompatible: function (name, weight, posture) {
      return Boolean(findCffFont(textEngineString(name), fontWeight(weight), fontPosture(posture)));
    },
  };
}

export var noMovieFonts = createMovieFontLookup([]);

export var contentElementState = new WeakMap();
export var normalizeContentRotation = enumValue(textEngine.TextRotation);

export class ContentElement {
  constructor(elementFormat, eventMirror, textRotation = 'rotate0') {
    if (new.target === ContentElement) throw textEngineError('ArgumentError', 'ContentElement is abstract');
    contentElementState.set(this, {
      group: null, textBlock: null, format: null, mirror: null, rotation: 'rotate0', text: null, children: null,
    });
    this.userData = null;
    this.textRotation = textRotation;
    this.eventMirror = eventMirror;
    this.elementFormat = elementFormat;
  }

  get elementFormat() { return contentElementState.get(this).format; }
  set elementFormat(format) {
    validateContentFormat(format);
    if (format != null) elementFormatState.get(format).locked = true;
    contentElementState.get(this).format = format ?? null;
    invalidateContentLines(this);
  }

  get eventMirror() { return contentElementState.get(this).mirror; }
  set eventMirror(mirror) {
    if (mirror != null && !(mirror instanceof EventDispatcher)) throw new TypeError('ContentElement.eventMirror must be an EventDispatcher');
    contentElementState.get(this).mirror = mirror ?? null;
    invalidateContentLines(this);
  }

  get groupElement() { return contentElementState.get(this).group; }
  get rawText() { return contentText(this, true); }
  get text() { return contentText(this, false); }

  get textBlock() {
    var state = contentElementState.get(this);
    while (state.group) state = contentElementState.get(state.group);
    return state.textBlock;
  }

  get textBlockBeginIndex() {
    if (!this.textBlock) return -1;
    var offset = 0;
    for (var child = this, group = child.groupElement; group; child = group, group = group.groupElement) {
      for (var sibling of contentElementState.get(group).children) {
        if (sibling === child) break;
        offset += contentLength(sibling);
      }
    }
    return offset;
  }

  get textRotation() { return contentElementState.get(this).rotation; }
  set textRotation(value) {
    var rotation = normalizeContentRotation(value);
    if (rotation === 'auto') throw textEngineError('ArgumentError', 'ContentElement does not support automatic rotation');
    var state = contentElementState.get(this);
    if (rotation !== 'rotate0' && (rotatedContentAncestor(state.group) || state.children?.some(rotatedContent))) {
      throw textEngineError('ArgumentError', 'ContentElement rotations cannot be nested');
    }
    state.rotation = rotation;
    invalidateContentLines(this);
  }
}
Object.defineProperty(ContentElement, 'GRAPHIC_ELEMENT', { value: 0xfdef });
Object.defineProperty(FontDescription, 'isFontCompatible', { value: function (name, weight, posture) {
  var lookup = global.__swoof?.fontLookup || noMovieFonts;
  return lookup.isFontCompatible(name, weight, posture);
}, configurable: true, writable: true });

export function contentText(element, includeGraphics) {
  var state = contentElementState.get(element);
  return state.children ? state.children.map(function (child) { return contentText(child, includeGraphics); }).join('')
    : state.graphicElement && !includeGraphics ? '' : state.text;
}

export function contentLength(element) {
  var state = contentElementState.get(element);
  return state.children ? state.children.reduce(function (length, child) { return length + contentLength(child); }, 0)
    : state.text?.length || 0;
}

export function rotatedContent(element) {
  var state = contentElementState.get(element);
  return state.rotation !== 'rotate0' || (state.children && state.children.some(rotatedContent));
}

export function rotatedContentAncestor(group) {
  for (var element = group; element; element = contentElementState.get(element).group) {
    if (contentElementState.get(element).rotation !== 'rotate0') return true;
  }
  return false;
}

export function validateContentFormat(format) {
  if (format != null && !elementFormatState.has(format)) {
    throw new TypeError('ContentElement.elementFormat must be an ElementFormat');
  }
}

export function contentRange(begin, end, length) {
  if (begin < 0 || end < begin || end > length) throw new RangeError('ContentElement range is out of bounds');
}

export class TextElement extends ContentElement {
  constructor(text, elementFormat, eventMirror, textRotation) {
    super(elementFormat, eventMirror, textRotation);
    this.text = text;
  }

  get text() { return contentElementState.get(this).text; }
  set text(value) {
    contentElementState.get(this).text = textEngineString(value);
    invalidateContentLines(this);
  }

  replaceText(beginIndex, endIndex, text) {
    var begin = beginIndex | 0, end = endIndex | 0, original = this.text ?? '';
    contentRange(begin, end, original.length);
    this.text = original.slice(0, begin) + (text == null ? '' : String(text)) + original.slice(end);
  }
}

export class GraphicElement extends ContentElement {
  constructor(graphic, elementWidth = 15, elementHeight = 15, elementFormat, eventMirror, textRotation) {
    super(elementFormat, eventMirror, textRotation);
    var state = contentElementState.get(this);
    state.graphicElement = true;
    state.text = String.fromCharCode(ContentElement.GRAPHIC_ELEMENT);
    this.elementWidth = elementWidth;
    this.elementHeight = elementHeight;
    this.graphic = graphic;
  }

  get elementWidth() { return contentElementState.get(this).elementWidth; }
  set elementWidth(value) {
    value = Number(value);
    if (!Number.isFinite(value) || value < 0) throw new RangeError('GraphicElement dimensions must be finite and non-negative');
    contentElementState.get(this).elementWidth = value;
    invalidateContentLines(this);
  }

  get elementHeight() { return contentElementState.get(this).elementHeight; }
  set elementHeight(value) {
    value = Number(value);
    if (!Number.isFinite(value) || value < 0) throw new RangeError('GraphicElement dimensions must be finite and non-negative');
    contentElementState.get(this).elementHeight = value;
    invalidateContentLines(this);
  }

  get graphic() { return contentElementState.get(this).graphic; }
  set graphic(value) {
    if (value != null && !(value instanceof DisplayObject)) throw new TypeError('GraphicElement.graphic must be a DisplayObject');
    var state = contentElementState.get(this), placement = state.placement;
    if (placement && (value ?? null) !== state.graphic) placeFteGraphic(placement.line, placement.atom, value ?? null);
    state.graphic = value ?? null;
  }
}

export class GroupElement extends ContentElement {
  constructor(elements, elementFormat, eventMirror, textRotation) {
    super(null, eventMirror, textRotation);
    validateContentFormat(elementFormat);
    contentElementState.get(this).children = [];
    this.setElements(elements);
    this.elementFormat = elementFormat;
  }

  get elementCount() { return contentElementState.get(this).children.length; }

  getElementAt(index) {
    index |= 0;
    var children = contentElementState.get(this).children;
    contentRange(index, index + 1, children.length);
    return children[index];
  }

  getElementIndex(element) { return contentElementState.get(this).children.indexOf(element); }

  getElementAtCharIndex(charIndex) {
    var remaining = charIndex | 0;
    if (remaining >= 0) {
      for (var child of contentElementState.get(this).children) {
        var length = contentLength(child);
        if (remaining < length) return child;
        remaining -= length;
      }
    }
    throw new RangeError('GroupElement character index is out of bounds');
  }

  setElements(elements) {
    replaceGroupChildren(this, 0, this.elementCount, validateGroupChildren(this, elements));
  }

  replaceElements(beginIndex, endIndex, elements) {
    var begin = beginIndex | 0, end = endIndex | 0;
    contentRange(begin, end, this.elementCount);
    var removed = replaceGroupChildren(this, begin, end, validateGroupChildren(this, elements));
    var result = new Vector(removed.length, false);
    for (var i = 0; i < removed.length; i++) result[i] = removed[i];
    Object.defineProperties(result, {
      __swoofVectorType: { value: 'Object' },
      __swoofVectorTypeName: { value: ContentElement.__swoofQualifiedName },
      __swoofVectorElementClass: { value: ContentElement },
    });
    return result;
  }

  groupElements(beginIndex, endIndex) {
    var begin = beginIndex | 0, end = endIndex | 0;
    contentRange(begin, end, this.elementCount);
    var group = new GroupElement();
    var grouped = replaceGroupChildren(this, begin, end, [group]);
    replaceGroupChildren(group, 0, 0, grouped);
    return group;
  }

  ungroupElements(groupIndex) {
    groupIndex |= 0;
    var group = this.getElementAt(groupIndex);
    if (!(group instanceof GroupElement)) throw textEngineError('ArgumentError', 'Expected a GroupElement');
    var elements = replaceGroupChildren(group, 0, group.elementCount, []);
    replaceGroupChildren(this, groupIndex, groupIndex + 1, elements);
  }

  splitTextElement(elementIndex, splitIndex) {
    var index = elementIndex | 0, split = splitIndex | 0;
    var element = this.getElementAt(index);
    if (!(element instanceof TextElement)) throw textEngineError('ArgumentError', 'Expected a TextElement');
    var text = element.text ?? '';
    contentRange(split, split, text.length);
    var latter = new TextElement(text.slice(split), element.elementFormat, element.eventMirror, element.textRotation);
    element.text = text.slice(0, split);
    replaceGroupChildren(this, index + 1, index + 1, [latter]);
    return latter;
  }

  mergeTextElements(beginIndex, endIndex) {
    var begin = beginIndex | 0, end = endIndex | 0;
    contentRange(begin, end, this.elementCount);
    if (begin === end) throw new RangeError('No TextElements to merge');
    var elements = contentElementState.get(this).children.slice(begin, end);
    if (elements.some(function (element) { return !(element instanceof TextElement); })) {
      throw textEngineError('ArgumentError', 'The range must contain only TextElements');
    }
    if (elements.length > 1) {
      elements[0].text = elements.map(function (element) { return element.text; }).join('');
      replaceGroupChildren(this, begin + 1, end, []);
    }
    return elements[0];
  }
}

export function validateGroupChildren(group, elements) {
  if (elements == null) return [];
  if (!Array.isArray(elements)) throw new TypeError('GroupElement elements must be a Vector');
  var children = Array.from(elements), seen = new Set();
  var rotatedAncestor = rotatedContentAncestor(group);
  for (var child of children) {
    var state = contentElementState.get(child);
    if (!state || !(child instanceof TextElement || child instanceof GroupElement || child instanceof GraphicElement) ||
        state.group || state.textBlock || seen.has(child)) {
      throw textEngineError('ArgumentError', 'GroupElement requires distinct, unowned content elements');
    }
    for (var parent = group; parent; parent = contentElementState.get(parent).group) {
      if (parent === child) throw textEngineError('ArgumentError', 'GroupElement cannot contain itself or an ancestor');
    }
    if (rotatedAncestor && rotatedContent(child)) throw textEngineError('ArgumentError', 'ContentElement rotations cannot be nested');
    seen.add(child);
  }
  return children;
}

export function replaceGroupChildren(group, begin, end, children) {
  var state = contentElementState.get(group), previous = state.children;
  var removed = previous.slice(begin, end);
  state.children = previous.slice(0, begin).concat(children, previous.slice(end));
  for (var element of removed) contentElementState.get(element).group = null;
  for (var element of children) contentElementState.get(element).group = group;
  invalidateContentLines(group);
  return removed;
}

export var textBlockState = new WeakMap();
export var textLineState = new WeakMap();
export var tabStopState = new WeakMap();
export var textJustifierState = new WeakMap();
export var normalizeTabAlignment = enumValue(textEngine.TabAlignment);
export var normalizeLineJustification = enumValue(textEngine.LineJustification);
export var normalizeJustificationStyle = enumValue(textEngine.JustificationStyle);
export var DEFAULT_FTE_TAB_INTERVAL = 36; // Half an inch at 20 twips per pixel.
export var fteMeasureContext;
export var fteGraphemeSegmenter;

export function justifierLocale(value) {
  var locale = textEngineString(value);
  if (!locale || locale.length < 2) throw textEngineError('ArgumentError', 'Invalid TextJustifier locale');
  return locale;
}

export class TextJustifier {
  constructor(locale, lineJustification) {
    if (new.target === TextJustifier) throw textEngineError('ArgumentError', 'TextJustifier is abstract');
    textJustifierState.set(this, { locale: justifierLocale(locale), lineJustification: normalizeLineJustification(lineJustification) });
  }

  get locale() { return textJustifierState.get(this).locale; }
  get lineJustification() { return textJustifierState.get(this).lineJustification; }
  set lineJustification(value) { textJustifierState.get(this).lineJustification = normalizeLineJustification(value); }

  static getJustifierForLocale(value) {
    var locale = justifierLocale(value);
    return /^(ja|ko|zh)(?:$|[-_])/i.test(locale) ? new EastAsianJustifier(locale) : new SpaceJustifier(locale);
  }
}

export class SpaceJustifier extends TextJustifier {
  constructor(locale = 'en', lineJustification = 'unjustified', letterSpacing = false) {
    super(locale, lineJustification);
    Object.assign(textJustifierState.get(this), { letterSpacing: Boolean(letterSpacing),
      minimumSpacing: 0.5, optimumSpacing: 1, maximumSpacing: 1.5 });
  }

  get letterSpacing() { return textJustifierState.get(this).letterSpacing; }
  set letterSpacing(value) { textJustifierState.get(this).letterSpacing = Boolean(value); }

  get minimumSpacing() { return textJustifierState.get(this).minimumSpacing; }
  set minimumSpacing(value) {
    var state = textJustifierState.get(this);
    value = Number(value);
    if (!Number.isFinite(value) || value < 0 || value > state.optimumSpacing) {
      throw textEngineError('ArgumentError', 'Invalid SpaceJustifier minimumSpacing');
    }
    state.minimumSpacing = value;
  }

  get optimumSpacing() { return textJustifierState.get(this).optimumSpacing; }
  set optimumSpacing(value) {
    var state = textJustifierState.get(this);
    value = Number(value);
    if (!Number.isFinite(value) || value < state.minimumSpacing || value > state.maximumSpacing) {
      throw textEngineError('ArgumentError', 'Invalid SpaceJustifier optimumSpacing');
    }
    state.optimumSpacing = value;
  }

  get maximumSpacing() { return textJustifierState.get(this).maximumSpacing; }
  set maximumSpacing(value) {
    var state = textJustifierState.get(this);
    value = Number(value);
    if (!Number.isFinite(value) || value < state.optimumSpacing || value > Infinity) {
      throw textEngineError('ArgumentError', 'Invalid SpaceJustifier maximumSpacing');
    }
    state.maximumSpacing = value;
  }

  clone() {
    var copy = new SpaceJustifier(this.locale, this.lineJustification, this.letterSpacing);
    Object.assign(textJustifierState.get(copy), textJustifierState.get(this));
    return copy;
  }
}

export class EastAsianJustifier extends TextJustifier {
  constructor(locale = 'ja', lineJustification = 'allButLast', justificationStyle = 'pushInKinsoku') {
    super(locale, lineJustification);
    this.justificationStyle = justificationStyle;
    this.composeTrailingIdeographicSpaces = false;
  }

  get justificationStyle() { return textJustifierState.get(this).justificationStyle; }
  set justificationStyle(value) { textJustifierState.get(this).justificationStyle = normalizeJustificationStyle(value); }

  get composeTrailingIdeographicSpaces() { return textJustifierState.get(this).composeTrailingIdeographicSpaces; }
  set composeTrailingIdeographicSpaces(value) { textJustifierState.get(this).composeTrailingIdeographicSpaces = Boolean(value); }

  clone() {
    var copy = new EastAsianJustifier(this.locale, this.lineJustification, this.justificationStyle);
    copy.composeTrailingIdeographicSpaces = this.composeTrailingIdeographicSpaces;
    return copy;
  }
}

export class TabStop {
  constructor(alignment = 'start', position = 0, decimalAlignmentToken = '') {
    tabStopState.set(this, {});
    this.alignment = alignment;
    this.position = position;
    this.decimalAlignmentToken = decimalAlignmentToken;
  }

  get alignment() { return tabStopState.get(this).alignment; }
  set alignment(value) { tabStopState.get(this).alignment = normalizeTabAlignment(value); }

  get position() { return tabStopState.get(this).position; }
  set position(value) {
    value = Number(value);
    if (!Number.isFinite(value) || value < 0) throw textEngineError('ArgumentError', 'TabStop position must be finite and non-negative');
    tabStopState.get(this).position = value;
  }

  get decimalAlignmentToken() { return tabStopState.get(this).decimalAlignmentToken; }
  set decimalAlignmentToken(value) { tabStopState.get(this).decimalAlignmentToken = textEngineString(value); }
}

export function copyTabStops(stops) {
  if (stops == null) return null;
  if (!Array.isArray(stops)) throw new TypeError('TextBlock.tabStops must be a Vector');
  var copy = new Vector(stops.length, false);
  for (var i = 0; i < stops.length; i++) {
    var stop = tabStopState.get(stops[i]);
    if (!stop || (i && stop.position <= copy[i - 1].position)) {
      throw textEngineError('ArgumentError', 'TextBlock.tabStops must be sorted by increasing position');
    }
    copy[i] = new TabStop(stop.alignment, stop.position, stop.decimalAlignmentToken);
  }
  Object.defineProperties(copy, {
    __swoofVectorType: { value: 'Object' },
    __swoofVectorTypeName: { value: TabStop.__swoofQualifiedName },
    __swoofVectorElementClass: { value: TabStop },
  });
  return copy;
}

export function invalidateContentLines(element) {
  var block = element.textBlock;
  if (!block) return;
  var state = textBlockState.get(block);
  state.atoms = null;
  invalidateTextLines(state.lines, 0);
}

export function invalidateTextLines(lines, start) {
  for (var i = start; i < lines.length; i++) textLineState.get(lines[i]).validity = 'invalid';
}

export class TextBlock {
  constructor(content, tabStops, textJustifier, lineRotation = 'rotate0', baselineZero = 'roman', bidiLevel = 0,
    applyNonLinearFontScaling = true, baselineFontDescription = null, baselineFontSize = 12) {
    textBlockState.set(this, { content: null, lines: [], atoms: null, result: null, fontLookup: global.__swoof?.fontLookup });
    this.tabStops = tabStops ?? null;
    this.textJustifier = textJustifier ?? new SpaceJustifier();
    this.lineRotation = normalizeContentRotation(lineRotation);
    this.baselineZero = baselineZero;
    this.bidiLevel = bidiLevel;
    this.applyNonLinearFontScaling = Boolean(applyNonLinearFontScaling);
    this.baselineFontDescription = baselineFontDescription;
    this.baselineFontSize = Number(baselineFontSize);
    this.userData = null;
    this.content = content;
  }

  get bidiLevel() { return textBlockState.get(this).bidiLevel; }
  set bidiLevel(value) {
    value |= 0;
    if (value < 0) throw textEngineError('ArgumentError', 'TextBlock bidiLevel must be non-negative');
    var state = textBlockState.get(this);
    if (state.bidiLevel === value) return;
    state.bidiLevel = value;
    state.atoms = null;
    invalidateTextLines(state.lines, 0);
  }

  get content() { return textBlockState.get(this).content; }
  set content(content) {
    var state = textBlockState.get(this), previous = state.content;
    if ((content ?? null) === previous) return;
    if (content != null) {
      var element = contentElementState.get(content);
      if (!element || element.group || element.textBlock) throw textEngineError('ArgumentError', 'TextBlock requires unowned content');
    }
    if (previous) contentElementState.get(previous).textBlock = null;
    if (content != null) contentElementState.get(content).textBlock = this;
    state.content = content ?? null;
    state.atoms = null;
    invalidateTextLines(state.lines, 0);
  }

  get tabStops() { return copyTabStops(textBlockState.get(this).tabStops); }
  set tabStops(stops) {
    var state = textBlockState.get(this);
    state.tabStops = copyTabStops(stops);
    invalidateTextLines(state.lines, 0);
  }

  get textJustifier() { return textBlockState.get(this).textJustifier.clone(); }
  set textJustifier(value) {
    if (!(value instanceof SpaceJustifier || value instanceof EastAsianJustifier) || !textJustifierState.has(value)) {
      throw textEngineError('ArgumentError', 'Expected a supported TextJustifier');
    }
    var state = textBlockState.get(this);
    state.textJustifier = value.clone();
    invalidateTextLines(state.lines, 0);
  }

  get firstLine() { return textBlockState.get(this).lines[0] ?? null; }
  get lastLine() { return textBlockState.get(this).lines.at(-1) ?? null; }
  get firstInvalidLine() {
    return textBlockState.get(this).lines.find(function (line) { return line.validity !== 'valid'; }) ?? null;
  }
  get textLineCreationResult() { return textBlockState.get(this).result; }

  createTextLine(previousLine = null, width = TextLine.MAX_LINE_WIDTH, lineOffset = 0, fitSomething = false) {
    return composeTextLine(this, null, previousLine, width, lineOffset, fitSomething);
  }

  recreateTextLine(line, previousLine = null, width = TextLine.MAX_LINE_WIDTH, lineOffset = 0, fitSomething = false) {
    if (!textLineState.has(line) || line.validity === 'static') throw textEngineError('ArgumentError', 'Expected a reusable TextLine');
    return composeTextLine(this, line, previousLine, width, lineOffset, fitSomething);
  }

  releaseLines(first, last) {
    var lines = textBlockState.get(this).lines;
    var start = lines.indexOf(first), end = lines.indexOf(last);
    if (start < 0 || end < start) throw textEngineError('ArgumentError', 'Expected an owned TextLine range');
    detachTextLines(this, start, end - start + 1);
  }

  releaseLineCreationData() { textBlockState.get(this).atoms = null; }

  getTextLineAtCharIndex(index) {
    index |= 0;
    var state = textBlockState.get(this);
    contentRange(index, index + 1, state.content ? contentLength(state.content) : 0);
    return state.lines.find(function (line) {
      return index >= line.textBlockBeginIndex && index < line.textBlockBeginIndex + line.rawTextLength;
    }) ?? null;
  }
}

export function createMovieTextBlock(fontLookup) {
  class MovieTextBlock extends TextBlock {
    constructor(...args) {
      super(...args);
      textBlockState.get(this).fontLookup = fontLookup;
    }
  }
  Object.defineProperty(MovieTextBlock, Symbol.hasInstance, { value: function (value) {
    return Function.prototype[Symbol.hasInstance].call(this === MovieTextBlock ? TextBlock : this, value);
  } });
  MovieTextBlock.__swoofQualifiedName = TextBlock.__swoofQualifiedName;
  return MovieTextBlock;
}

export class TextLine extends DisplayObjectContainer {
  constructor() { throw textEngineError('ArgumentError', 'TextLine must be created by TextBlock'); }

  get textBlock() { return textLineState.get(this).textBlock; }
  get previousLine() { return textLineState.get(this).previousLine; }
  get nextLine() { return textLineState.get(this).nextLine; }
  get textBlockBeginIndex() { return textLineState.get(this).textBlockBeginIndex; }
  get rawTextLength() { return textLineState.get(this).rawTextLength; }
  get textWidth() { return textLineState.get(this).textWidth; }
  get textHeight() { return textLineState.get(this).textHeight; }
  get ascent() { return textLineState.get(this).ascent; }
  get descent() { return textLineState.get(this).descent; }
  get specifiedWidth() { return textLineState.get(this).specifiedWidth; }
  get hasGraphicElement() { return textLineState.get(this).hasGraphicElement; }
  get hasTabs() { return textLineState.get(this).hasTabs; }
  get unjustifiedTextWidth() { return textLineState.get(this).unjustifiedTextWidth; }
  get totalAscent() { return textLineState.get(this).totalAscent; }
  get totalDescent() { return textLineState.get(this).totalDescent; }
  get totalHeight() { return textLineState.get(this).totalHeight; }

  get atomCount() {
    var state = textLineState.get(this);
    if (state.validity === 'static') throw new Error('TextLine is static');
    return state.atomCount;
  }

  get validity() { return textLineState.get(this).validity; }
  set validity(value) {
    value = textEngineString(value);
    if (value === 'possiblyInvalid') throw textEngineError('ArgumentError', 'Cannot set possiblyInvalid');
    var state = textLineState.get(this);
    if (state.validity === 'static') throw textEngineError('ArgumentError', 'TextLine is static');
    if (value === 'static' && state.textBlock) state.textBlock.releaseLines(this, this);
    state.validity = value;
  }

  getAtomBounds(index) { return fteAtomBounds(fteAtom(this, index)); }
  getAtomCenter(index) {
    var atom = fteAtom(this, index);
    return atom.x + atom.width / 2;
  }
  getAtomTextBlockBeginIndex(index) { return fteAtom(this, index).begin; }
  getAtomTextBlockEndIndex(index) { return fteAtom(this, index).end; }
  getAtomBidiLevel(index) { return fteAtom(this, index).level; }
  getAtomGraphic(index) {
    var graphic = fteAtom(this, index).graphic;
    return graphic?.parent === this ? graphic : null;
  }
  getAtomIndexAtCharIndex(index) {
    index |= 0;
    var state = textLineState.get(this);
    if (state.validity === 'static') throw new Error('TextLine is static');
    return state.atoms.findIndex(function (atom) { return index >= atom.begin && index < atom.end; });
  }
  getAtomIndexAtPoint(stageX, stageY) {
    var state = textLineState.get(this);
    if (state.validity === 'static') throw new Error('TextLine is static');
    var point = this.globalToLocal(new Point(stageX, stageY));
    return state.atoms.findIndex(function (atom) {
      return point.x >= atom.x && point.x < atom.x + atom.width && fteAtomBounds(atom).containsPoint(point);
    });
  }
  getBounds(target) {
    if (this._scrollRect) return displayBoundsInTarget(this, target, true);
    return new Rectangle(target === this ? 0 : this.x, (target === this ? 0 : this.y) - this.ascent, this.width, this.height);
  }
}
TextLine.prototype[textLineMark] = true;
Object.defineProperty(TextLine, 'MAX_LINE_WIDTH', { value: 1000000 });

var textEngineTypes = {
  FontDescription: FontDescription, ElementFormat: ElementFormat,
  ContentElement: ContentElement, TextElement: TextElement, GroupElement: GroupElement, GraphicElement: GraphicElement,
  TextBlock: TextBlock, TextLine: TextLine, TabStop: TabStop,
  TextJustifier: TextJustifier, SpaceJustifier: SpaceJustifier, EastAsianJustifier: EastAsianJustifier,
};
for (var [engineName, engineType] of Object.entries(textEngineTypes)) {
  textEngine[engineName] = engineType;
  Object.defineProperty(engineType, '__swoofQualifiedName', { value: 'flash.text.engine.' + engineName });
}

export function fteAtom(line, index) {
  index |= 0;
  var state = textLineState.get(line);
  if (state.validity === 'static') throw new Error('TextLine is static');
  contentRange(index, index + 1, state.atomCount);
  return state.atoms[index];
}
export function fteAtomBounds(atom) {
  if (atom.graphicTop != null) return new Rectangle(atom.x, atom.graphicTop, atom.width, atom.graphicHeight);
  return new Rectangle(atom.x, -atom.ascent, atom.width, atom.ascent + atom.descent);
}

export function flashDeviceFontAlias(name) {
  if (name === '_serif') return 'serif';
  if (name === '_sans') return 'sans-serif';
  if (name === '_typewriter') return 'monospace';
}

export function fteFont(format, fontLookup) {
  var description = format?.fontDescription, size = format?.fontSize ?? 12;
  var fontNames = (description?.fontName || '_serif').split(',').map(function (name) { return name.trim(); });
  var names = fontNames.map(function (name) {
    return flashDeviceFontAlias(name) || JSON.stringify(name);
  });
  if (description?.fontLookup === 'embeddedCFF' && fontLookup) {
    for (var name of fontNames) {
      var family = fontLookup.findReadyCffFont(name, description.fontWeight, description.fontPosture);
      if (!family) continue;
      names.unshift(JSON.stringify(family));
      break;
    }
  }
  return (description?.fontPosture === 'italic' ? 'italic ' : '') +
    (description?.fontWeight === 'bold' ? 'bold ' : '') + size + 'px ' + names.join(',');
}

export function collectFteAtoms(element, atoms, begin, fontLookup) {
  var state = contentElementState.get(element);
  if (state.children) {
    for (var child of state.children) begin = collectFteAtoms(child, atoms, begin, fontLookup);
    return begin;
  }
  if (state.graphicElement) {
    var height = state.elementHeight, baselineShift = state.format?.baselineShift || 0;
    atoms.push({ begin: begin, end: begin + 1, text: '', graphicElement: element, width: state.elementWidth,
      graphicAlpha: Math.max(0, Math.min(1, state.format?.alpha ?? 1)),
      graphicTop: baselineShift - height, graphicHeight: height,
      ascent: Math.max(0, height - baselineShift), descent: Math.max(0, baselineShift),
      breakAfter: state.format?.breakOpportunity !== 'none' });
    return begin + 1;
  }
  var format = state.format, size = format?.fontSize ?? 12, font = fteFont(format, fontLookup);
  if (fteMeasureContext === undefined) fteMeasureContext = global.document?.createElement('canvas')?.getContext('2d') || null;
  if (fteMeasureContext) fteMeasureContext.font = font;
  var textValue = state.text || '';
  var parts;
  if (/[^\x00-\x7f]/u.test(textValue) && typeof global.Intl?.Segmenter === 'function') {
    if (!fteGraphemeSegmenter) fteGraphemeSegmenter = new global.Intl.Segmenter(undefined, { granularity: 'grapheme' });
    parts = Array.from(fteGraphemeSegmenter.segment(textValue), function (entry) { return entry.segment; });
  } else parts = textValue.match(/\r\n|[\s\S]/gu) || [];
  for (var text of parts) {
    var newline = text === '\r\n' || text === '\n' || text === '\r';
    var tab = text === '\t';
    var invisible = newline || tab || text === '\u200b';
    var measured = invisible ? null : fteMeasureContext?.measureText(text);
    var width = invisible ? 0 : Math.max(0, (measured?.width ?? size * 0.6) + (format?.trackingLeft || 0) + (format?.trackingRight || 0));
    var shift = format?.baselineShift || 0;
    atoms.push({ begin: begin, end: begin + text.length, text: invisible ? '' : text, newline: newline, tab: tab,
      tracking: Boolean(format?.trackingLeft || format?.trackingRight),
      breakAfter: format?.breakOpportunity === 'all' || format?.breakOpportunity === 'any' ||
        format?.breakOpportunity !== 'none' && /[\s\u200b-]/u.test(text),
      width: width, font: font, alpha: format?.alpha ?? 1, color: format?.color ?? 0, shift: shift,
      ascent: Math.max(0, (measured?.fontBoundingBoxAscent ?? size * 0.8) - shift),
      descent: Math.max(0, (measured?.fontBoundingBoxDescent ?? size * 0.2) + shift),
    });
    begin += text.length;
  }
  return begin;
}

export function fteBidiType(atom) {
  if (/\p{Number}/u.test(atom.text)) return 'number';
  if (!/\p{Letter}/u.test(atom.text)) return 'neutral';
  return /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(atom.text) ? 'rtl' : 'ltr';
}

export function fteShapingMatch(left, right) {
  return right && left.level === right.level && left.font === right.font && left.color === right.color &&
    left.alpha === right.alpha && left.shift === right.shift && !left.tracking && !right.tracking && left.text && right.text;
}

export function resolveFteBidi(atoms, base) {
  var baseDirection = base & 1 ? 'rtl' : 'ltr';
  var previous = baseDirection;
  for (var atom of atoms) {
    var type = fteBidiType(atom);
    if (atom.newline) previous = baseDirection;
    if (type === 'ltr' || type === 'rtl') previous = type;
    atom.direction = type === 'number' ? (previous === 'rtl' ? 'number' : 'ltr') : type;
  }
  for (var i = 1; i + 1 < atoms.length; i++) {
    if (atoms[i - 1].direction === 'number' && atoms[i + 1].direction === 'number' && /[.,\u066b\u066c]/u.test(atoms[i].text)) {
      atoms[i].direction = 'number';
    }
  }
  var next = baseDirection;
  for (var i = atoms.length - 1; i >= 0; i--) {
    var item = atoms[i];
    if (item.newline) next = baseDirection;
    item.nextDirection = next;
    if (item.direction !== 'neutral') next = item.direction === 'number' ? 'rtl' : item.direction;
  }
  previous = baseDirection;
  for (var item of atoms) {
    if (item.newline) previous = baseDirection;
    var direction = item.direction === 'neutral' ? (previous === item.nextDirection ? previous : baseDirection) : item.direction;
    if (item.direction !== 'neutral') previous = item.direction === 'number' ? 'rtl' : item.direction;
    item.level = direction === 'rtl' ? (base | 1) : direction === 'number' ? (base | 1) + 1 : base + (base & 1);
  }
  if (!fteMeasureContext) return;
  for (var start = 0; start < atoms.length;) {
    var first = atoms[start], end = start + 1;
    if ((first.level & 1) && first.text) {
      while (fteShapingMatch(first, atoms[end])) end++;
      if (end > start + 1) {
        var run = atoms.slice(start, end);
        var text = run.map(function (atom) { return atom.text; }).join('');
        var width = run.reduce(function (sum, atom) { return sum + atom.width; }, 0);
        fteMeasureContext.font = first.font;
        fteMeasureContext.direction = 'rtl';
        var shaped = fteMeasureContext.measureText(text).width;
        if (width > 0 && Number.isFinite(shaped)) for (var atom of run) atom.width *= shaped / width;
      }
    }
    start = end;
  }
  fteMeasureContext.direction = 'ltr';
}

export function layoutFteBidi(atoms, base) {
  if (atoms.some(function (atom) { return atom.tab; })) return null;
  var odd = atoms.filter(function (atom) { return atom.level & 1; });
  if (!odd.length) return null;
  var visual = atoms.slice(), minOdd = odd.reduce(function (min, atom) { return Math.min(min, atom.level); }, Infinity);
  var max = atoms.reduce(function (level, atom) { return Math.max(level, atom.level); }, base);
  for (var level = max; level >= minOdd; level--) {
    for (var start = 0; start < visual.length;) {
      if (visual[start].level < level) { start++; continue; }
      var end = start + 1;
      while (end < visual.length && visual[end].level >= level) end++;
      for (var left = start, right = end - 1; left < right; left++, right--) {
        var item = visual[left]; visual[left] = visual[right]; visual[right] = item;
      }
      start = end;
    }
  }
  var x = 0, minInk = Infinity, maxInk = 0;
  for (var atom of visual) {
    atom.x = x;
    x += atom.width;
    if (atom.graphicElement || /\S/u.test(atom.text)) { minInk = Math.min(minInk, atom.x); maxInk = x; }
  }
  if (minInk === Infinity) minInk = 0;
  for (var atom of visual) atom.x -= minInk;
  return { visual: visual, width: maxInk - minInk };
}

export function fteTabWidth(stops, atoms, index, advance, lineOffset) {
  var origin = advance + lineOffset, field = [], fieldWidth = 0, fieldText = '';
  if (stops?.some(function (stop) { return stop.position > origin && stop.alignment !== 'start'; })) {
    for (var i = index + 1; i < atoms.length && !atoms[i].tab && !atoms[i].newline; i++) {
      var atom = atoms[i];
      field.push({ offset: fieldText.length, x: fieldWidth });
      fieldText += atom.text;
      fieldWidth += atom.width;
    }
  }
  for (var stop of stops || []) {
    if (stop.position <= origin) continue;
    var inset = 0;
    if (stop.alignment === 'center') inset = fieldWidth / 2;
    if (stop.alignment === 'end') inset = fieldWidth;
    if (stop.alignment === 'decimal') {
      var token = stop.decimalAlignmentToken;
      var offset = token ? fieldText.indexOf(token) : -1;
      inset = fieldWidth;
      if (offset >= 0) {
        for (var entry of field) {
          if (entry.offset > offset) break;
          inset = entry.x;
        }
      }
    }
    var gap = stop.position - origin - inset;
    if (gap >= 0) return gap;
  }
  var last = stops?.at(-1)?.position || 0;
  var steps = Math.max(1, Math.floor((origin - last) / DEFAULT_FTE_TAB_INTERVAL) + 1);
  return last + steps * DEFAULT_FTE_TAB_INTERVAL - origin;
}

export function justifyFteLine(justifier, atoms, width, naturalWidth) {
  if (atoms.some(function (atom) { return atom.tab || (atom.level & 1); })) return naturalWidth;
  var eastAsian = justifier instanceof EastAsianJustifier;
  var first = atoms.findIndex(function (atom) { return atom.graphicElement || /\S/u.test(atom.text); });
  if (first < 0) return naturalWidth;
  var last = atoms.findLastIndex(function (atom) {
    return atom.graphicElement || /\S/u.test(atom.text) || eastAsian && justifier.composeTrailingIdeographicSpaces && atom.text === '\u3000';
  });
  var composedWidth = atoms[last].x + atoms[last].width;
  var spaces = [], letters = [];
  var cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  for (var i = first; i < last; i++) {
    var atom = atoms[i], next = atoms[i + 1];
    if (atom.text === ' ') spaces.push(i);
    if (eastAsian ? (/\S/u.test(atom.text) && /\S/u.test(next.text) && (cjk.test(atom.text) || cjk.test(next.text))) :
        (justifier.letterSpacing && /[\p{Letter}\p{Number}]/u.test(atom.text) && /[\p{Letter}\p{Number}]/u.test(next.text))) {
      letters.push(i);
    }
  }

  var remaining = width - composedWidth;
  if (!remaining || (!spaces.length && !letters.length)) return composedWidth;
  if (eastAsian && remaining < 0 && justifier.justificationStyle === 'pushOutOnly') return composedWidth;

  var adjustments = new Map();
  if (spaces.length) {
    var spaceWidth = spaces.reduce(function (sum, index) { return sum + atoms[index].width; }, 0);
    if (spaceWidth > 0) {
      var min = eastAsian ? 0 : justifier.minimumSpacing;
      var max = eastAsian || !letters.length ? Infinity : justifier.maximumSpacing;
      var ratio = Math.max(min, Math.min(max, 1 + remaining / spaceWidth));
      for (var index of spaces) {
        var adjustment = atoms[index].width * (ratio - 1);
        adjustments.set(index, adjustment);
        remaining -= adjustment;
      }
    }
  }
  if (letters.length && remaining > 0) {
    var letterExtra = remaining / letters.length;
    for (var index of letters) adjustments.set(index, letterExtra);
  }
  var offset = 0;
  for (var i = 0; i < atoms.length; i++) {
    atoms[i].x += offset;
    var adjustment = adjustments.get(i) || 0;
    atoms[i].width += adjustment;
    offset += adjustment;
  }
  return composedWidth + offset;
}

export function breakFteLine(block, start, width, lineOffset, fitSomething) {
  var readyCount = block.fontLookup?.readyCount() || 0;
  if (!block.atoms || block.readyFonts !== readyCount) {
    block.atoms = [];
    block.readyFonts = readyCount;
    if (block.content) collectFteAtoms(block.content, block.atoms, 0, block.fontLookup);
    resolveFteBidi(block.atoms, block.bidiLevel);
  }
  var atoms = block.atoms, first = atoms.findIndex(function (atom) { return atom.begin === start; });
  if (first < 0) { block.result = 'complete'; return null; }
  var end = first, lastBreak = first, advance = 0;
  var tabWidths = new Map();
  var justifier = block.textJustifier;
  var mode = justifier.lineJustification;
  var optimum = mode !== 'unjustified' && justifier instanceof SpaceJustifier ? justifier.optimumSpacing : 1;
  if (optimum !== 1 && atoms.some(function (atom) { return atom.tab; })) optimum = 1;
  block.result = 'success';
  for (; end < atoms.length; end++) {
    var atom = atoms[end];
    if (atom.newline) { end++; break; }
    var atomWidth = atom.tab ? fteTabWidth(block.tabStops, atoms, end, advance, lineOffset) :
      atom.width * (atom.text === ' ' ? optimum : 1);
    if (atom.tab) tabWidths.set(end, atomWidth);
    if (advance + atomWidth > width) {
      if (end > first && /^\s+$/u.test(atom.text) && atom.breakAfter) {
        while (end < atoms.length && /^\s+$/u.test(atoms[end].text) && atoms[end].breakAfter) end++;
      } else if (atom.tab && end > first) break;
      else if (lastBreak > first) end = lastBreak;
      else if (end > first || fitSomething) {
        if (end === first) end++;
        block.result = 'emergency';
      } else { block.result = 'insufficientWidth'; return null; }
      break;
    }
    advance += atomWidth;
    if (atom.breakAfter) lastBreak = end + 1;
  }
  var lineAtoms = [], x = 0, ascent = 0, descent = 0, inkWidth = 0, hasTabs = false, hasGraphicElement = false;
  for (var i = first; i < end; i++) {
    var item = atoms[i];
    var itemWidth = tabWidths.get(i) ?? item.width;
    if (!item.newline) lineAtoms.push({ ...item, x: x, width: itemWidth });
    hasTabs = hasTabs || Boolean(item.tab);
    hasGraphicElement = hasGraphicElement || Boolean(item.graphicElement);
    x += itemWidth;
    if (item.graphicElement || /\S/u.test(item.text)) inkWidth = x;
    ascent = Math.max(ascent, item.ascent);
    descent = Math.max(descent, item.descent);
  }
  var bidi = layoutFteBidi(lineAtoms, block.bidiLevel);
  if (bidi) inkWidth = bidi.width;
  var justify = mode === 'allIncludingLast' || end < atoms.length &&
    (mode === 'allButLast' || mode === 'allButMandatoryBreak' && !atoms[end - 1].newline);
  var textWidth = justify ? justifyFteLine(justifier, lineAtoms, width, inkWidth) : inkWidth;
  return { atoms: lineAtoms, visualAtoms: bidi?.visual, textBlockBeginIndex: start, rawTextLength: atoms[end - 1].end - start,
    specifiedWidth: width, textWidth: textWidth, unjustifiedTextWidth: inkWidth, atomCount: lineAtoms.length,
    ascent: ascent, descent: descent, totalAscent: ascent, totalDescent: descent,
    hasTabs: hasTabs, hasGraphicElement: hasGraphicElement,
    textHeight: ascent + descent, totalHeight: ascent + descent };
}

export function relinkTextLines(block, lines) {
  for (var i = 0; i < lines.length; i++) {
    var state = textLineState.get(lines[i]);
    state.textBlock = block;
    state.previousLine = lines[i - 1] ?? null;
    state.nextLine = lines[i + 1] ?? null;
  }
}

export function detachTextLines(block, start, count) {
  var lines = textBlockState.get(block).lines;
  for (var line of lines.splice(start, count)) {
    var state = textLineState.get(line);
    for (var atom of state.atoms) {
      if (!atom.graphicElement) continue;
      var graphic = contentElementState.get(atom.graphicElement);
      if (graphic.placement?.line === line) graphic.placement = null;
      atom.graphicElement = null;
    }
    state.textBlock = state.previousLine = state.nextLine = null;
    state.validity = 'invalid';
  }
  invalidateTextLines(lines, start);
  relinkTextLines(block, lines);
}

export function placeFteGraphic(line, atom, graphic) {
  var previous = atom.graphic;
  if (graphic && isStageDescendant(graphic, line)) throw new Error('An inline graphic cannot contain its TextLine');
  var index = previous?.parent === line ? line.getChildIndex(previous) : line.numChildren;
  var opacity = textLineState.get(line).graphicOpacity;
  opacity.delete(previous);
  if (previous && previous.parent === line) line.removeChild(previous);
  atom.graphic = graphic;
  if (graphic) {
    if (atom.graphicAlpha !== 1) opacity.set(graphic, atom.graphicAlpha);
    graphic.x = atom.x;
    graphic.y = atom.graphicTop;
    line.addChildAt(graphic, Math.min(index, line.numChildren));
  }
}

export function composeTextLine(block, recycled, previous, width, lineOffset, fitSomething) {
  var state = textBlockState.get(block), lines = state.lines;
  var previousIndex = previous == null ? -1 : lines.indexOf(previous);
  if (previous != null && (previousIndex < 0 || previous.validity !== 'valid' || previous === recycled)) {
    throw textEngineError('ArgumentError', 'Previous TextLine must be valid and owned by this TextBlock');
  }
  width = Number(width);
  if (!Number.isFinite(width) || width > TextLine.MAX_LINE_WIDTH || (width < 0 && !fitSomething)) {
    throw textEngineError('ArgumentError', 'TextLine width is out of range');
  }
  var start = previousIndex < 0 ? 0 : previous.textBlockBeginIndex + previous.rawTextLength;
  lineOffset = Number(lineOffset);
  var layout = breakFteLine(state, start, width, Number.isFinite(lineOffset) ? lineOffset : 0, fitSomething);
  if (!layout) return null;
  if (recycled) {
    for (var atom of layout.atoms) {
      var candidate = atom.graphicElement && contentElementState.get(atom.graphicElement).graphic;
      if (candidate && isStageDescendant(candidate, recycled)) throw new Error('An inline graphic cannot contain its TextLine');
    }
  }
  if (recycled && recycled.textBlock) recycled.textBlock.releaseLines(recycled, recycled);
  var insertion = previous ? lines.indexOf(previous) + 1 : 0;
  var stop = insertion;
  while (stop < lines.length && lines[stop].textBlockBeginIndex < start + layout.rawTextLength) stop++;
  if (stop > insertion) detachTextLines(block, insertion, stop - insertion);
  var line = recycled || Object.create(TextLine.prototype);
  var parent = line.parent ?? null;
  if (recycled) while (line.numChildren) line.removeChildAt(line.numChildren - 1);
  applySuper(DisplayObjectContainer, line);
  line.parent = parent;
  line.userData = null;
  line.width = layout.textWidth;
  line.height = layout.textHeight;
  textLineState.set(line, { ...layout, validity: 'valid', textBlock: block, graphicOpacity: new Map() });
  lines.splice(insertion, 0, line);
  relinkTextLines(block, lines);
  for (var atom of layout.atoms) {
    if (!atom.graphicElement) continue;
    var graphic = contentElementState.get(atom.graphicElement);
    placeFteGraphic(line, atom, graphic.graphic);
    graphic.placement = { line: line, atom: atom };
  }
  return line;
}

export function paintFteLine(ctx, line) {
  var alpha = ctx.globalAlpha;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  var state = textLineState.get(line);
  var atoms = state.visualAtoms || state.atoms;
  for (var i = 0; i < atoms.length; i++) {
    var atom = atoms[i];
    if (!/\S/u.test(atom.text)) continue;
    ctx.font = atom.font;
    ctx.fillStyle = '#' + (atom.color & 0xffffff).toString(16).padStart(6, '0');
    ctx.globalAlpha = alpha * atom.alpha;
    var text = atom.text;
    var rtl = state.visualAtoms && (atom.level & 1);
    ctx.direction = rtl ? 'rtl' : 'ltr';
    if (rtl) while (fteShapingMatch(atom, atoms[i + 1])) text = atoms[++i].text + text;
    ctx.fillText(text, atom.x, atom.shift);
  }
  ctx.globalAlpha = alpha;
}

