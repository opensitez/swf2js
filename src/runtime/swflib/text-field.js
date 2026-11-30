  var fixedTextFieldSizes = new WeakMap();
  function textFieldUsesCenteredAutoSize(field) {
    return field._swoofAuthoredText && field.type === TextFieldType.DYNAMIC &&
      !field.wordWrap && field.autoSize === TextFieldAutoSize.CENTER;
  }
  function textFieldFitsContent(field) {
    return textFieldUsesCenteredAutoSize(field) ||
      (field.type === TextFieldType.DYNAMIC && (!field.wordWrap || field._swoofAuthoredText) &&
        (field.autoSize === 'left' || field.autoSize === true));
  }
  var textFieldSizeProperties = {
    width: {
      enumerable: true, configurable: true,
      get: function () {
        return !this.wordWrap && textFieldFitsContent(this) ? layoutTextField(this).width : fixedTextFieldSizes.get(this).width;
      },
      set: function (value) { fixedTextFieldSizes.get(this).width = value; },
    },
    height: {
      enumerable: true, configurable: true,
      get: function () { return textFieldFitsContent(this) ? layoutTextField(this).height : fixedTextFieldSizes.get(this).height; },
      set: function (value) { fixedTextFieldSizes.get(this).height = value; },
    },
  };
  function bindTextFieldSize(field) {
    fixedTextFieldSizes.set(field, { width: field.width, height: field.height });
    Object.defineProperties(field, textFieldSizeProperties);
  }
  var avm1TextFieldEvents = new WeakMap();
  function addAvm1TextFieldListener(listener) {
    var state = avm1TextFieldEvents.get(this);
    if (!state || !listener || listener === this || typeof listener !== 'object' && typeof listener !== 'function' ||
        state.listeners.has(listener)) return false;
    state.listeners.add(listener);
    return true;
  }
  function removeAvm1TextFieldListener(listener) {
    return avm1TextFieldEvents.get(this)?.listeners.delete(listener) ?? false;
  }
  function broadcastAvm1TextField(field, event) {
    var state = avm1TextFieldEvents.get(field);
    if (!state || field._swoofDetached) return;
    var listeners = Array.from(state.listeners);
    state.invoke(field, field, event);
    for (var listener of listeners) {
      if (!field._swoofDetached && !listener._swoofDetached && state.listeners.has(listener)) {
        state.invoke(field, listener, event);
      }
    }
  }
  function commitAvm1TextFieldScroll(field, vertical, horizontal) {
    var state = avm1TextFieldEvents.get(field);
    if (!state || field._swoofDetached) return;
    vertical = vertical ?? state.scrollV;
    horizontal = horizontal ?? state.scrollH;
    if (vertical === state.scrollV && horizontal === state.scrollH) return;
    state.scrollV = vertical;
    state.scrollH = horizontal;
    broadcastAvm1TextField(field, 'onScroller');
  }
  function writeAvm1TextFieldScroll(field, horizontal, value) {
    var property = horizontal ? 'scrollH' : 'scrollV';
    if ((horizontal ? field._scrollH : field[property]) === value) return;
    var alias = horizontal ? 'hscroll' : 'scroll';
    var previous = field[alias];
    field[property] = value;
    var next = field[alias];
    if (next !== previous) commitAvm1TextFieldScroll(field, horizontal ? undefined : next, horizontal ? next : undefined);
  }
  function nativeTextHorizontalViewport(field) {
    var viewport = field._swoofOverlayElement?._swoofHorizontalScroll;
    return viewport?.field === field && viewport.maxScrollH != null ? viewport : null;
  }
  function nativeTextVerticalViewport(field) {
    var viewport = field._swoofOverlayElement?._swoofVerticalScroll;
    return viewport?.field === field ? viewport : null;
  }
  var avm1TextFieldScrollProperties = {
    scroll: {
      enumerable: true,
      get: function () { return textFirstVisibleLine(this, nativeTextVerticalViewport(this) || layoutTextField(this)) + 1; },
      set: function (value) { writeAvm1TextFieldScroll(this, false, value); },
    },
    hscroll: {
      enumerable: true,
      get: function () { return textHorizontalScroll(this, nativeTextHorizontalViewport(this) || layoutTextField(this)); },
      set: function (value) { writeAvm1TextFieldScroll(this, true, value); },
    },
    maxscroll: { enumerable: true, get: function () { return this.maxScrollV; }, set: function () {} },
    maxhscroll: { enumerable: true, get: function () { return this.maxScrollH; }, set: function () {} },
    bottomScroll: { enumerable: true, get: function () { return this.bottomScrollV; }, set: function () {} },
    addListener: { configurable: true, writable: true, value: addAvm1TextFieldListener },
    removeListener: { configurable: true, writable: true, value: removeAvm1TextFieldListener },
  };
  function bindAvm1TextFieldScroll(field, invoke) {
    avm1TextFieldEvents.set(field, { listeners: new Set(), invoke: invoke, scrollV: 1, scrollH: 0 });
    Object.defineProperties(field, avm1TextFieldScrollProperties);
  }
  function applyCsmTextSettings(field, settings) {
    if (!settings) return;
    field.antiAliasType = settings.useFlashType === 1 ? AntiAliasType.ADVANCED : AntiAliasType.NORMAL;
    field.gridFitType = csmGridFitTypes[settings.gridFit] ?? GridFitType.PIXEL;
    field.thickness = settings.thickness;
    field.sharpness = settings.sharpness;
  }
  var textFieldColorRanges = new WeakMap();
  var avm1NewTextFormats = new WeakMap();
  function copyAvm1NewTextFormat(format) {
    var copy = Object.assign(new TextFormat(), format);
    if (Array.isArray(copy.tabStops)) copy.tabStops = copy.tabStops.slice();
    return copy;
  }
  function getAvm1NewTextFormat() {
    return copyAvm1NewTextFormat(avm1NewTextFormats.get(this) || this.defaultTextFormat);
  }
  function setAvm1NewTextFormat(format) {
    if (!(format instanceof TextFormat)) return;
    var next = getAvm1NewTextFormat.call(this);
    for (var key of Object.keys(next)) {
      if (format[key] != null) next[key] = format[key];
    }
    avm1NewTextFormats.set(this, copyAvm1NewTextFormat(next));
  }
  function bindAvm1TextFieldFormat(field) {
    field.getNewTextFormat = getAvm1NewTextFormat;
    field.setNewTextFormat = setAvm1NewTextFormat;
  }
  function TextField() {
    InteractiveObject.call(this);
    this.width = 100;
    this.height = 100;
    this.type = TextFieldType.DYNAMIC;
    this._text = '';
    this._htmlText = '';
    this._htmlTextExplicit = false;
    this.defaultTextFormat = new TextFormat();
    this.textColor = 0;
    this.background = false;
    this.backgroundColor = 0xffffff;
    this.border = false;
    this.borderColor = 0;
    this.selectable = true;
    this.wordWrap = false;
    this.multiline = false;
    this.embedFonts = false;
    this.antiAliasType = AntiAliasType.NORMAL;
    this.gridFitType = GridFitType.PIXEL;
    this.thickness = 0;
    this.sharpness = 0;
    this.displayAsPassword = false;
    this.autoSize = 'none';
    this._maxChars = 0;
    this._restrict = null;
    this.scrollH = 0;
    this.scrollV = 1;
    this.length = 0;
    this.mouseWheelEnabled = true;
    this.selectionBeginIndex = 0;
    this.selectionEndIndex = 0;
    this.caretIndex = 0;
    this._swoofSelectionPending = false;
  }
  TextField.prototype = Object.create(InteractiveObject.prototype);
  TextField.prototype.constructor = TextField;
  function createMovieTextField(fontDefinitions, base = TextField) {
    if (base !== TextField) return base;
    function MovieTextField() {
      var field = Reflect.construct(TextField, [], new.target || MovieTextField);
      field._swoofEmbeddedFontDefinitions = fontDefinitions;
      return field;
    }
    MovieTextField.prototype = Object.create(TextField.prototype, { constructor: { value: MovieTextField } });
    Object.defineProperty(MovieTextField, Symbol.hasInstance, { value: function (value) {
      return Function.prototype[Symbol.hasInstance].call(this === MovieTextField ? TextField : this, value);
    } });
    MovieTextField.__swoofQualifiedName = 'flash.text.TextField';
    return MovieTextField;
  }
  Object.defineProperty(TextField.prototype, 'type', {
    get: function () { return this._type || TextFieldType.DYNAMIC; },
    set: function (value) {
      this._type = value === TextFieldType.INPUT ? TextFieldType.INPUT : TextFieldType.DYNAMIC;
      this.tabEnabled = this._type === TextFieldType.INPUT;
    },
  });
  Object.defineProperties(TextField.prototype, {
    autoSize: {
      configurable: true, enumerable: true,
      get: function () { return this._autoSize; },
      set: function (value) {
        this._autoSize = value;
        if (value === TextFieldAutoSize.LEFT && !fixedTextFieldSizes.has(this)) bindTextFieldSize(this);
      },
    },
    condenseWhite: {
      get: function () { return !!this._condenseWhite; },
      set: function (value) { this._condenseWhite = !!value; },
    },
    styleSheet: {
      get: function () { return this._styleSheet || null; },
      set: function (value) {
        if (value != null && !(value instanceof StyleSheet)) throw new TypeError('Expected a StyleSheet');
        this._styleSheet = value;
        if (value && !fixedTextFieldSizes.has(this)) bindTextFieldSize(this);
      },
    },
    restrict: {
      get: function () { return this._restrict; },
      set: function (value) { this._restrict = value == null ? null : String(value); },
    },
    maxChars: {
      get: function () { return this._maxChars; },
      set: function (value) {
        this._maxChars = Math.max(0, value | 0);
        this._swoofMaxCharsExplicit = true;
      },
    },
  });
  function decodeTextEntities(text) {
    return String(text).replace(/&(#x[0-9a-f]+|#\d+|nbsp|amp|lt|gt|quot|apos|#39);/gi, function (match, entity) {
      var key = entity.toLowerCase();
      if (key === 'nbsp') return '\u00a0';
      if (key === 'amp') return '&';
      if (key === 'lt') return '<';
      if (key === 'gt') return '>';
      if (key === 'quot') return '"';
      if (key === 'apos' || key === '#39') return "'";
      var code = key.indexOf('#x') === 0 ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      try { return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match; }
      catch (_) { return match; }
    });
  }
  function htmlTextToPlainText(markup, condenseWhite) {
    return plainTextFromHtmlLines(parseHtmlTextLines(markup, {}, null, condenseWhite));
  }
  function plainTextFromHtmlLines(lines) {
    return lines.map(function (line) {
      return line.runs.map(function (run) { return run.text; }).join('');
    }).join('\n');
  }
  function uniformHtmlRunProperty(lines, name) {
    var value = lines.find(function (line) { return line.runs.length; })?.runs[0].style[name];
    if (value == null) return null;
    return lines.every(function (line) {
      return line.runs.every(function (run) { return run.style[name] === value; });
    }) ? value : null;
  }
  Object.defineProperty(TextField.prototype, 'text', {
    enumerable: true, configurable: true,
    get: function () { return this._text || ''; },
    set: function (value) {
      if (this.styleSheet) { this.htmlText = value; return; }
      this._text = value == null ? '' : String(value);
      this._htmlText = this._text;
      this._htmlTextExplicit = false;
      this._htmlCondenseWhite = false;
      this._swoofHtmlLetterSpacing = null;
      this._swoofHtmlKerning = null;
      this._swoofAppliedTextColor = null;
      var next = avm1NewTextFormats.get(this);
      if (next) {
        this.defaultTextFormat = copyAvm1NewTextFormat(next);
        if (next.color != null) this.textColor = next.color;
      }
      textFieldColorRanges.delete(this);
      this.length = this._text.length;
    },
  });
  Object.defineProperty(TextField.prototype, 'htmlText', {
    enumerable: true, configurable: true,
    get: function () { return this._htmlText || ''; },
    set: function (value) {
      this._htmlText = value == null ? '' : String(value);
      this._htmlTextExplicit = true;
      this._htmlCondenseWhite = this.condenseWhite;
      this._swoofAppliedTextColor = null;
      textFieldColorRanges.delete(this);
      var lines = parseHtmlTextLines(this._htmlText, {}, null, this._htmlCondenseWhite);
      this._text = plainTextFromHtmlLines(lines);
      this._swoofHtmlLetterSpacing = uniformHtmlRunProperty(lines, 'letterSpacing');
      this._swoofHtmlKerning = uniformHtmlRunProperty(lines, 'kerning');
      this.length = this._text.length;
    },
  });
  TextField.prototype.appendText = function (s) {
    this.text = (this.text || '') + (s == null ? '' : String(s));
    this.length = this.text.length;
  };
  TextField.prototype.replaceText = function (begin, end, text) {
    var t = this.text || '';
    this.text = t.slice(0, begin | 0) + (text == null ? '' : String(text)) + t.slice(end | 0);
    this.length = this.text.length;
  };
  function setTextColorRange(field, start, end, color) {
    if (start >= end) return;
    var ranges = [];
    for (var range of textFieldColorRanges.get(field) || []) {
      if (range.end <= start || range.start >= end) ranges.push(range);
      else {
        if (range.start < start) ranges.push({ start: range.start, end: start, color: range.color });
        if (range.end > end) ranges.push({ start: end, end: range.end, color: range.color });
      }
    }
    ranges.push({ start: start, end: end, color: color });
    ranges.sort(function (a, b) { return a.start - b.start; });
    textFieldColorRanges.set(field, ranges);
  }
  TextField.prototype.setTextFormat = function (format, beginIndex, endIndex) {
    if (!format) return;
    var fromStart = beginIndex == null || beginIndex === -1 || beginIndex === 0;
    var throughEnd = endIndex == null || endIndex === -1 || endIndex === this.length;
    var wholeField = fromStart && throughEnd;
    if (!wholeField && !this._htmlTextExplicit && format instanceof TextFormat && format.color != null &&
        Object.keys(format).every(function (key) { return key === 'color' || format[key] == null; })) {
      var start = fromStart ? 0 : Math.max(0, beginIndex | 0);
      var end = throughEnd ? this.length : Math.min(this.length, endIndex | 0);
      setTextColorRange(this, start, end, format.color);
      return;
    }
    var authored = this._swoofAuthoredText || (this._swoofAvm1TextField && this._swoofCharacterId != null);
    if (wholeField && authored && format instanceof TextFormat) {
      var previous = this.defaultTextFormat;
      var merged = new TextFormat();
      for (var property of Object.keys(merged)) {
        merged[property] = format[property] ?? previous?.[property] ?? null;
      }
      this.defaultTextFormat = merged;
    } else this.defaultTextFormat = format;
    if (wholeField && format.color != null) {
      this._swoofAppliedTextColor = format.color;
      textFieldColorRanges.delete(this);
    }
  };
  TextField.prototype.getTextFormat = function () {
    return this.defaultTextFormat ? this.defaultTextFormat.clone() : new TextFormat();
  };
  TextField.prototype.setSelection = function (beginIndex, endIndex) {
    var len = String(this.text || '').length;
    var begin = Math.max(0, Math.min(len, beginIndex | 0));
    var end = Math.max(0, Math.min(len, endIndex | 0));
    this.selectionBeginIndex = Math.min(begin, end);
    this.selectionEndIndex = Math.max(begin, end);
    this.caretIndex = end;
    this._swoofSelectionPending = true;
    try {
      if (typeof globalThis !== 'undefined' && typeof globalThis.__swoof_applyTextSelection === 'function') {
        globalThis.__swoof_applyTextSelection(this);
      }
    } catch (_) {}
  };
  function TextLineMetrics(x, width, height, ascent, descent, leading) {
    this.x = +x || 0;
    this.width = +width || 0;
    this.height = +height || 0;
    this.ascent = +ascent || 0;
    this.descent = +descent || 0;
    this.leading = +leading || 0;
  }

  function textLineAt(layout, index) {
    var line = layout.lines[index | 0];
    if (!line) throw new RangeError('Line index is out of range.');
    return line;
  }

  TextField.prototype.getLineText = function (index) { return textLineAt(layoutTextField(this), index).text; };
  TextField.prototype.getLineLength = function (index) { return textLineAt(layoutTextField(this), index).text.length; };
  TextField.prototype.getLineOffset = function (index) { return textLineAt(layoutTextField(this), index).start; };
  TextField.prototype.getLineMetrics = function (index) {
    var layout = layoutTextField(this), line = textLineAt(layout, index);
    var bounds = authoredTextLocalBounds(this);
    return new TextLineMetrics((bounds?.x || 0) + line.x - textHorizontalScroll(this, layout), line.width, line.height,
      line.ascent, line.descent, line.leading);
  };
  TextField.prototype.getLineIndexOfChar = function (charIndex) {
    var index = charIndex | 0, lines = layoutTextField(this).lines;
    if (index < 0 || index >= this.length) return -1;
    return lines.findIndex(function (line) { return index < line.start + line.text.length; });
  };
  TextField.prototype.getLineIndexAtPoint = function (x, y) {
    var layout = layoutTextField(this);
    var bounds = authoredTextLocalBounds(this);
    x = Number(x) - (bounds?.x || 0);
    y = Number(y) - (bounds?.y || 0);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 ||
        x >= layout.width || y >= layout.height) return -1;
    var first = textFirstVisibleLine(this, layout);
    var absoluteY = y + layout.lines[first].y;
    for (var i = first + 1; i < layout.lines.length; i++) {
      if (absoluteY < layout.lines[i].y) return i - 1;
    }
    return layout.lines.length - 1;
  };

  TextField.prototype.getFirstCharInParagraph = function (charIndex) {
    return textParagraphAt(this, charIndex).paragraphStart;
  };
  TextField.prototype.getParagraphLength = function (charIndex) {
    var line = textParagraphAt(this, charIndex);
    return line.paragraphEnd - line.paragraphStart + ((charIndex | 0) === this.length ? 1 : 0);
  };

  function textParagraphAt(field, charIndex) {
    var index = charIndex | 0, lines = layoutTextField(field).lines;
    if (index < 0 || index > field.length) throw new RangeError('Character index is out of range.');
    if (index === field.length) return lines[lines.length - 1];
    return lines[field.getLineIndexOfChar(index)];
  }

  function textRunAdvance(run, index, ctx) {
    if (index <= 0) return 0;
    if (index >= run.text.length) return run.width;
    var addedSpacing = (run.justifiedSpacing || 0) * index;
    var glyphs = run.embeddedGlyphs || run.spacedGlyphs;
    if (glyphs) {
      var advance = glyphs.find(function (glyph) { return glyph.index === index; })?.x;
      return advance == null ? run.width : advance + addedSpacing;
    }
    ctx = ctx || getTextMeasurementContext();
    if (ctx) return measureTextRun(ctx, run.text.slice(0, index), run.style).width + addedSpacing;
    return run.width * Array.from(run.text.slice(0, index)).length / Array.from(run.text).length;
  }

  TextField.prototype.getCharBoundaries = function (charIndex) {
    var index = charIndex | 0, lineIndex = this.getLineIndexOfChar(index);
    var layout = layoutTextField(this), first = textFirstVisibleLine(this, layout);
    if (lineIndex < first) return null;
    var line = layout.lines[lineIndex], y = line.y - layout.lines[first].y;
    if (layout.height > 0 && y >= layout.height) return null;
    var x = line.x - textHorizontalScroll(this, layout);
    for (var run of line.runs) {
      var start = index - run.start;
      if (start >= 0 && start < run.text.length) {
        if (start > 0 && run.text.codePointAt(start - 1) > 0xffff) start--;
        var end = start + (run.text.codePointAt(start) > 0xffff ? 2 : 1);
        var advance = textRunAdvance(run, start);
        var bounds = authoredTextLocalBounds(this);
        return new Rectangle((bounds?.x || 0) + x + advance, (bounds?.y || 0) + y + line.ascent - run.ascent,
          textRunAdvance(run, end) - advance, run.ascent + run.descent);
      }
      x += run.width;
    }
    return null;
  };

  TextField.prototype.getCharIndexAtPoint = function (x, y) {
    x = Number(x); y = Number(y);
    var lineIndex = this.getLineIndexAtPoint(x, y);
    if (lineIndex < 0) return -1;
    var layout = layoutTextField(this), first = textFirstVisibleLine(this, layout);
    var line = layout.lines[lineIndex], lineY = line.y - layout.lines[first].y;
    var bounds = authoredTextLocalBounds(this);
    x -= (bounds?.x || 0) + line.x - textHorizontalScroll(this, layout);
    y -= bounds?.y || 0;
    if (x < 0) return -1;
    for (var run of line.runs) {
      if (x < run.width) {
        var runY = lineY + line.ascent - run.ascent;
        if (y < runY || y >= runY + run.ascent + run.descent) return -1;
        for (var index = 0; index < run.text.length;) {
          var end = index + (run.text.codePointAt(index) > 0xffff ? 2 : 1);
          if (x < textRunAdvance(run, end)) return run.start + index;
          index = end;
        }
        return -1;
      }
      x -= run.width;
    }
    return -1;
  };

  Object.defineProperties(TextField.prototype, {
    numLines: { get: function () { return layoutTextField(this).lines.length; } },
    textWidth: { get: function () { return layoutTextField(this).textWidth; } },
    textHeight: { get: function () { return layoutTextField(this).textHeight; } },
    scrollH: {
      enumerable: true,
      get: function () {
        var viewport = nativeTextHorizontalViewport(this);
        return viewport ? textHorizontalScroll(this, viewport) : this._scrollH;
      },
      set: function (value) { this._scrollH = value; },
    },
    maxScrollH: { get: function () { return nativeTextHorizontalViewport(this)?.maxScrollH ?? layoutTextField(this).maxScrollH; } },
    maxScrollV: { get: function () { return nativeTextVerticalViewport(this)?.maxScrollV ?? layoutTextField(this).maxScrollV; } },
    bottomScrollV: { get: function () {
      var viewport = nativeTextVerticalViewport(this);
      if (viewport?.lineCount != null) {
        var first = textFirstVisibleLine(this, viewport);
        var top = this._swoofOverlayElement.scrollTop;
        // A newer script row is effective before its native pixel offset is painted.
        if (first + 1 !== viewport.requested) top = first ? viewport.paddingTop + first * viewport.lineHeight : 0;
        if (Number.isFinite(top)) {
          top = Math.max(0, Math.min(viewport.maxTop, top));
          var visibleRows = (top + viewport.clientHeight - viewport.paddingTop) / viewport.lineHeight;
          return Math.max(1, Math.min(viewport.lineCount, Math.ceil(visibleRows - 1e-9)));
        }
      }
      var layout = layoutTextField(this), bottom = textFirstVisibleLine(this, layout);
      var end = layout.lines[bottom].y + layout.height;
      while (bottom + 1 < layout.lines.length &&
             (!layout.height || layout.lines[bottom + 1].y < end)) bottom++;
      return bottom + 1;
    } },
  });

