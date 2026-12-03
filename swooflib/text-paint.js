import { cssColor } from './display.js';
import { Event, TextFieldType } from './events.js';
import { TextField, commitAvm1TextFieldScroll, decodeTextEntities, fixedTextFieldSizes, textFieldColorRanges, textFieldFitsContent, textFieldUsesCenteredAutoSize, textRunAdvance } from './text-field.js';
import { fontOutlineScale, layoutAdvancePixels } from './glyph-metrics.js';
import { flashDeviceFontAlias } from './text.js';

export function applyHtmlTextStyle(sheet, tag, classes, style) {
  var rule = sheet._styles.get(tag);
  for (var name of String(classes || '').split(/\s+/)) {
    var classRule = sheet._styles.get('.' + name);
    if (classRule) rule = { ...rule, ...classRule };
  }
  if (!rule) return;
  var format = sheet.transform({ ...rule });
  if (!format) return;
  for (var key of ['size', 'color', 'bold', 'italic', 'underline', 'letterSpacing', 'kerning']) {
    if (format[key] != null) style[key] = format[key];
  }
  if (format.font) {
    style.font = format.font;
    style.explicitFace = true;
  }
  var paragraphFormat;
  for (var key of ['align', 'leftMargin', 'rightMargin', 'indent', 'leading']) {
    if (format[key] == null) continue;
    if (!paragraphFormat) paragraphFormat = { ...style.paragraphFormat };
    paragraphFormat[key] = format[key];
  }
  if (paragraphFormat) style.paragraphFormat = paragraphFormat;
}

export function parseHtmlTextLines(markup, baseStyle, sheet, condenseWhite) {
  var align, listStyle, lines = [{ runs: [] }], style = Object.assign({}, baseStyle), stack = [], trailingParagraph = false;
  var paragraphStart, lastContentLine = -1, hasEmptyParagraphs = false, pendingWhite;
  function newLine(continuation) {
    pendingWhite = null;
    lines.push({ runs: [], align: align, listStyle: listStyle, format: style.paragraphFormat, continuation: continuation });
  }
  function syncEmptyLineFormat() {
    var line = lines[lines.length - 1];
    if (!line.runs.length) line.format = style.paragraphFormat;
  }
  function addRun(text, style) {
    trailingParagraph = false;
    lastContentLine = lines.length - 1;
    var runs = lines[lines.length - 1].runs, last = runs[runs.length - 1];
    if (last && !last.tab && last.style.bold === style.bold && last.style.italic === style.italic &&
        last.style.underline === style.underline && last.style.font === style.font &&
        last.style.explicitFace === style.explicitFace &&
        last.style.size === style.size && last.style.color === style.color &&
        last.style.letterSpacing === style.letterSpacing && last.style.kerning === style.kerning &&
        last.style.href === style.href && last.style.target === style.target) last.text += text;
    else runs.push({ text: text, style: Object.assign({}, style) });
  }
  function flushWhite() {
    if (pendingWhite) addRun(' ', pendingWhite);
    pendingWhite = null;
  }
  function addText(value) {
    value = decodeTextEntities(value);
    if (condenseWhite) {
      value = value.replace(/[ \t\f\r\n]+/g, ' ');
      if (value.startsWith(' ')) {
        if (!pendingWhite && lines[lines.length - 1].runs.length) pendingWhite = style;
        value = value.slice(1);
      }
      if (!value) return;
      flushWhite();
      if (value.endsWith(' ')) {
        pendingWhite = style;
        value = value.slice(0, -1);
      }
      addRun(value, style);
      return;
    }
    var parts = value.split(/\r\n|\r|\n/);
    for (var i = 0; i < parts.length; i++) {
      if (parts[i]) addRun(parts[i], style);
      if (i < parts.length - 1) { newLine(true); trailingParagraph = false; }
    }
  }
  function attrsFrom(source) {
    var attrs = Object.create(null), re = /([a-z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi, match;
    while ((match = re.exec(source))) attrs[match[1].toLowerCase()] = match[2] == null ? (match[3] == null ? match[4] : match[3]) : match[2];
    return attrs;
  }
  var tokens = String(markup || '').match(/<[^>]*>|[^<]+/g) || [];
  for (var ti = 0; ti < tokens.length; ti++) {
    var token = tokens[ti];
    if (token.charAt(0) !== '<') { addText(token); continue; }
    var tagMatch = /^<\s*(\/)?\s*([a-z0-9]+)\b([^>]*)>/i.exec(token);
    if (!tagMatch) continue;
    var closing = !!tagMatch[1], tag = tagMatch[2].toLowerCase();
    if (tag === 'br' || tag === 'sbr') { newLine(true); trailingParagraph = false; continue; }
    if (tag === 'tab') {
      if (!closing) {
        flushWhite();
        lines[lines.length - 1].runs.push({ text: '\t', tab: true, style: Object.assign({}, style) });
        trailingParagraph = false;
        lastContentLine = lines.length - 1;
      }
      continue;
    }
    if (tag === 'p' || tag === 'div' || tag === 'li') {
      var paragraphAlign = closing ? '' : String(attrsFrom(tagMatch[3]).align || '').toLowerCase();
      align = ['left', 'center', 'right'].includes(paragraphAlign) ? paragraphAlign : undefined;
      listStyle = tag === 'li' && !closing ? style : null;
      var line = lines[lines.length - 1];
      var emptyParagraph = closing && tag === 'p' && paragraphStart === line && !line.runs.length && lastContentLine >= 0;
      if (emptyParagraph) {
        line.emptyParagraph = true;
        hasEmptyParagraphs = true;
        newLine();
      } else if (line.runs.length) {
        newLine();
        trailingParagraph = closing;
      } else {
        line.align = align;
        line.listStyle = listStyle;
        line.continuation = false;
      }
      paragraphStart = tag === 'p' && !closing ? lines[lines.length - 1] : null;
      if (!sheet) continue;
    }
    if (tag !== 'b' && tag !== 'strong' && tag !== 'i' && tag !== 'em' && tag !== 'u' &&
        tag !== 'font' && tag !== 'a' && tag !== 'textformat' && !sheet) continue;
    if (closing) {
      for (var si = stack.length - 1; si >= 0; si--) if (stack[si].tag === tag) {
        style = stack[si].previous;
        stack.length = si;
        syncEmptyLineFormat();
        break;
      }
      continue;
    }
    var next = Object.assign({}, style), attrs = attrsFrom(tagMatch[3]);
    if (tag === 'b' || tag === 'strong') next.bold = true;
    else if (tag === 'i' || tag === 'em') next.italic = true;
    else if (tag === 'u') next.underline = true;
    else if (tag === 'font') {
      if (attrs.color) {
        next.color = attrs.color;
        next.explicitFontColor = true;
      }
      if (attrs.face) {
        next.font = attrs.face;
        next.explicitFace = true;
      }
      if (attrs.kerning === '0' || attrs.kerning === '1') next.kerning = attrs.kerning === '1';
      if (attrs.letterspacing?.trim() && Number.isFinite(+attrs.letterspacing)) next.letterSpacing = +attrs.letterspacing;
      if (attrs.size) {
        var parsedSize = parseFloat(attrs.size);
        if (/^\s*[+-]/.test(attrs.size)) parsedSize += style.size || 12;
        if (Number.isFinite(parsedSize) && parsedSize > 0) next.size = parsedSize;
      }
    } else if (tag === 'a') {
      next.href = attrs.href || '';
      next.target = attrs.target || '';
      if (next.href) {
        if (!next.explicitFontColor) next.color = '#0000ee';
        next.underline = true;
      }
    } else if (tag === 'textformat') {
      next.paragraphFormat = Object.assign({}, style.paragraphFormat);
      for (var key of ['leftMargin', 'rightMargin', 'indent', 'blockIndent', 'leading']) {
        var attribute = attrs[key.toLowerCase()];
        if (attribute?.trim() && Number.isFinite(+attribute)) next.paragraphFormat[key] = +attribute / 20;
      }
      if (attrs.tabstops) {
        var stops = attrs.tabstops.split(',').filter(function (value) { return value.trim(); })
          .map(function (value) { return +value / 20; })
          .filter(function (value) { return Number.isFinite(value) && value >= 0; });
        if (stops.length) next.paragraphFormat.tabStops = [...new Set(stops)].sort(function (a, b) { return a - b; });
      }
    }
    if (sheet) applyHtmlTextStyle(sheet, tag, attrs.class, next);
    stack.push({ tag: tag, previous: style });
    style = next;
    if (tag === 'textformat' || sheet) syncEmptyLineFormat();
  }
  if (trailingParagraph) lines.pop();
  if (hasEmptyParagraphs) lines = lines.filter(function (line, index) {
    return index <= lastContentLine || !line.emptyParagraph;
  });
  return lines;
}

export var textMeasurementContext;
export function getTextMeasurementContext() {
  if (textMeasurementContext) return textMeasurementContext;
  try {
    var canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1)
      : typeof document !== 'undefined' ? document.createElement('canvas') : null;
    textMeasurementContext = canvas && canvas.getContext('2d');
  } catch (_) {}
  return textMeasurementContext;
}

// Setting a canvas font parses the CSS font string, which is slow when text is measured run by
// run every frame. Each context remembers what it was last given and skips unchanged values.
var appliedFonts = new WeakMap();
export function setTextRunFont(ctx, style) {
  var name = String(style.font || 'Arial');
  var family = flashDeviceFontAlias(name) || '"' + name.replace(/["\\]/g, '\\$&') + '"';
  var font = (style.italic ? 'italic ' : '') + (style.bold ? 'bold ' : '') + style.size + 'px ' + family;
  var spacing = style.letterSpacing + 'px';
  var kerning = style.kerning == null ? 'auto' : style.kerning ? 'normal' : 'none';
  var applied = appliedFonts.get(ctx);
  // ctx.save()/restore() can change the font behind this cache, so compare with the live value.
  if (applied && applied.font === font && applied.spacing === spacing && applied.kerning === kerning && applied.live === ctx.font &&
    applied.liveSpacing === ctx.letterSpacing && applied.liveKerning === ctx.fontKerning) return;
  ctx.font = font;
  if ('letterSpacing' in ctx) ctx.letterSpacing = spacing;
  if ('fontKerning' in ctx) ctx.fontKerning = kerning;
  appliedFonts.set(ctx, { font: font, spacing: spacing, kerning: kerning, live: ctx.font, liveSpacing: ctx.letterSpacing, liveKerning: ctx.fontKerning });
}

export var embeddedFontLookups = new WeakMap();
export var embeddedFontFamilies = new WeakMap();
export var embeddedGlyphPaths = new WeakMap();
export function embeddedFontStyle(font) {
  return (font.bold ? 1 : 0) | (font.italic ? 2 : 0);
}

export function embeddedTextFont(style) {
  var definitions = style.embeddedFontDefinitions;
  var exportedId = style.embeddedFontAliases?.[style.font];
  var linked = exportedId == null ? null : definitions?.[exportedId];
  if (linked?.type === 'font' && linked.codes?.length && linked.layout) return linked;
  var name = style.font.toLowerCase();
  var font = style.embeddedFont;
  var primary = font?.codes && font.layout && name === String(font.name).toLowerCase() ? font : null;
  var requestedStyle = embeddedFontStyle(style);
  if (primary && ((!style.explicitFace && !requestedStyle) || embeddedFontStyle(primary) === requestedStyle)) return primary;
  if (!definitions) return primary;
  var families = embeddedFontFamilies.get(definitions);
  if (!families) {
    families = new Map();
    for (var candidate of Object.values(definitions)) {
      if (candidate?.type !== 'font' || !candidate.name || !candidate.codes?.length || !candidate.layout) continue;
      var family = candidate.name.toLowerCase();
      if (!families.has(family)) families.set(family, new Map());
      var faces = families.get(family), key = embeddedFontStyle(candidate);
      if (!faces.has(key)) faces.set(key, candidate);
    }
    embeddedFontFamilies.set(definitions, families);
  }
  var variants = families.get(name);
  return variants?.get(requestedStyle) || primary || variants?.values().next().value;
}

export function measureEmbeddedTextRun(text, style) {
  var font = embeddedTextFont(style);
  if (!font) return null;
  var lookup = embeddedFontLookups.get(font);
  if (!lookup) {
    lookup = { codes: new Map(), pairs: new Map() };
    font.codes.forEach(function (code, index) { lookup.codes.set(code, index); });
    for (var pair of font.layout.kerning || []) lookup.pairs.set(pair[0] * 65536 + pair[1], pair[2]);
    embeddedFontLookups.set(font, lookup);
  }
  var scale = fontOutlineScale(font, style.size);
  var advance = 0, index = 0, previous = -1, glyphs = [];
  for (var character of text) {
    var code = character.codePointAt(0);
    var glyphIndex = lookup.codes.get(code);
    if (glyphIndex === undefined) return null;
    var outline = font.glyphs[glyphIndex];
    if (!outline?.path?.length && /\S/u.test(character)) return null;
    if (style.kerning && previous >= 0) advance += lookup.pairs.get(previous * 65536 + code) || 0;
    glyphs.push({ outline: outline, index: index, x: layoutAdvancePixels(advance, scale) + style.letterSpacing * glyphs.length });
    advance += font.layout.advances[glyphIndex] || 0;
    index += character.length;
    previous = code;
  }
  return { text: text, style: style, width: layoutAdvancePixels(advance, scale) + style.letterSpacing * glyphs.length, ascent: font.layout.ascent * scale,
    descent: font.layout.descent * scale, embeddedGlyphs: glyphs, embeddedScale: scale };
}

export function paintEmbeddedTextRun(ctx, run, x, baseline, colorRanges, color) {
  if (!run.embeddedGlyphs || typeof Path2D === 'undefined') return false;
  for (var glyph of run.embeddedGlyphs) {
    if (!glyph.outline?.path?.length) continue;
    var path = embeddedGlyphPaths.get(glyph.outline);
    if (!path) {
      path = new Path2D();
      for (var command of glyph.outline.path) {
        if (command[0] === 'M') path.moveTo(command[1], command[2]);
        else if (command[0] === 'L') path.lineTo(command[1], command[2]);
        else if (command[0] === 'Q') path.quadraticCurveTo(command[1], command[2], command[3], command[4]);
        else if (command[0] === 'Z') path.closePath();
      }
      embeddedGlyphPaths.set(glyph.outline, path);
    }
    ctx.save();
    if (colorRanges) ctx.fillStyle = textPaintColor(colorRanges, run.start + glyph.index, color);
    ctx.translate(x + glyph.x, baseline);
    ctx.scale(run.embeddedScale, run.embeddedScale);
    ctx.fill(path, 'nonzero');
    ctx.restore();
  }
  return true;
}

export function measureTextRun(ctx, text, style) {
  var displayText = style.password ? '*'.repeat(Array.from(text).length) : text;
  var embedded = measureEmbeddedTextRun(displayText, style);
  if (embedded) {
    if (style.password) {
      embedded.displayText = displayText;
      embedded.text = text;
      // Map the masked glyphs back to the input's UTF-16 positions.
      var index = 0;
      for (var glyph of embedded.embeddedGlyphs) {
        glyph.index = index;
        index += text.codePointAt(index) > 0xffff ? 2 : 1;
      }
    }
    return embedded;
  }
  var metrics = null;
  var canMeasure = ctx && typeof ctx.measureText === 'function';
  if (canMeasure) {
    setTextRunFont(ctx, style);
    metrics = ctx.measureText(displayText);
  }
  var width = metrics && Number.isFinite(metrics.width) ? metrics.width : Array.from(text).length * style.size * 0.5;
  var spacedGlyphs;
  if (style.letterSpacing && (!canMeasure || !('letterSpacing' in ctx))) {
    spacedGlyphs = [];
    width = 0;
    var index = 0;
    for (var character of displayText) {
      spacedGlyphs.push({ text: character, index: index, x: width });
      var advance = canMeasure ? ctx.measureText(character).width : NaN;
      width += (Number.isFinite(advance) ? advance : style.size * 0.5) + style.letterSpacing;
      index += text.codePointAt(index) > 0xffff ? 2 : 1;
    }
  }
  return {
    text: text, displayText: displayText, style: style, width: width, spacedGlyphs: spacedGlyphs,
    ascent: metrics && Number.isFinite(metrics.fontBoundingBoxAscent) ? metrics.fontBoundingBoxAscent : style.size * 0.9,
    descent: metrics && Number.isFinite(metrics.fontBoundingBoxDescent) ? metrics.fontBoundingBoxDescent : style.size * 0.3,
  };
}

export function styledTextParagraphs(field, baseStyle) {
  if (field._htmlTextExplicit) {
    return parseHtmlTextLines(field.htmlText, baseStyle, field.styleSheet, field._htmlCondenseWhite)
      .map(function (line, index, lines) {
        return Object.assign({}, line, { terminator: index + 1 < lines.length ? '\n' : '' });
      });
  }
  var parts = String(field.text || '').split(/(\r\n|\r|\n)/), paragraphs = [];
  for (var i = 0; i < parts.length; i += 2) {
    paragraphs.push({ runs: parts[i] ? [{ text: parts[i], style: baseStyle }] : [], terminator: parts[i + 1] || '' });
  }
  return paragraphs;
}

export function measureHtmlTab(style, position, tabStops, measure) {
  var stop = tabStops?.find(function (value) { return value > position; });
  if (stop == null) {
    var last = tabStops?.[tabStops.length - 1] ?? 0;
    var interval = measure('    ', style).width || style.size * 2;
    stop = last + (Math.floor((position - last) / interval) + 1) * interval;
  }
  var run = measure('', style);
  run.text = '\t';
  run.tab = true;
  run.width = stop - position;
  return run;
}

export function wrapTextParagraph(paragraph, measure, availableWidth, tabStops) {
  var tokens = [], offset = 0;
  for (var run of paragraph.runs) {
    if (run.tab && !run.style.password) {
      tokens.push({ start: offset++, tab: run });
      continue;
    }
    // Keep nonbreaking spaces in the word on either side.
    var pieces = run.style.password ? [run.text] : run.text.match(/[^\t \f\v]+|[\t \f\v]+/g) || [];
    for (var piece of pieces) {
      var space = !run.style.password && /^[\t \f\v]/.test(piece);
      var last = tokens[tokens.length - 1];
      if (!last || last.space !== space) {
        last = { start: offset, space: space, runs: [], width: 0 };
        tokens.push(last);
      }
      var measured = measure(piece, run.style);
      measured.start = offset;
      last.runs.push(measured);
      last.width += measured.width;
      offset += piece.length;
    }
  }

  var rows = [], current = [], start = 0, currentWidth = 0;
  function finish(end) {
    while (current.length && !current[current.length - 1].tab && !current[current.length - 1].style.password &&
           /^[\t \f\v]+$/.test(current[current.length - 1].text)) current.pop();
    rows.push({ runs: current, start: start, end: end });
    current = [];
    start = end;
    currentWidth = 0;
  }
  function append(run) {
    current.push(run);
    currentWidth += run.width;
  }
  for (var token of tokens) {
    if (token.tab) {
      var tab = measureHtmlTab(token.tab.style, currentWidth, tabStops, measure);
      tab.start = token.start;
      append(tab);
      continue;
    }
    var room = availableWidth(rows.length);
    if (token.space && current.length === 0) continue;
    if (!token.space && current.length && currentWidth + token.width > room) {
      finish(token.start);
      room = availableWidth(rows.length);
    }
    if (token.space || token.width <= room || room <= 0) {
      token.runs.forEach(append);
      continue;
    }
    // Split an overlong word on Unicode code points, keeping UTF-16 offsets.
    var position = token.start;
    for (var part of token.runs) {
      var chunk = null;
      for (var character of part.text) {
        var candidate = measure((chunk ? chunk.text : '') + character, part.style);
        if ((current.length || chunk) && currentWidth + candidate.width > availableWidth(rows.length)) {
          if (chunk) append(chunk);
          finish(position);
          candidate = measure(character, part.style);
        }
        chunk = candidate;
        position += character.length;
        chunk.start = position - chunk.text.length;
      }
      if (chunk) append(chunk);
    }
  }
  finish(offset + paragraph.terminator.length);
  return rows;
}

export function justifyTextRow(runs, extraWidth) {
  if (!(extraWidth > 0) || runs.some(function (run) { return run.tab; })) return 0;
  var spaces = runs.filter(function (run) { return /^ +$/.test(run.text); });
  var count = spaces.reduce(function (sum, run) { return sum + run.text.length; }, 0);
  if (!count) return 0;
  var addedSpacing = extraWidth / count;
  for (var run of spaces) {
    run.justifiedSpacing = addedSpacing;
    run.width += run.text.length * addedSpacing;
  }
  return extraWidth;
}

export function alignTextRow(line, align, width, rightMargin) {
  if (align === 'center') {
    var room = Math.max(0, width - rightMargin - line.x);
    line.x += Math.max(0, room - line.width) / 2;
  } else if (align === 'right' || align === 'end') line.x = width - rightMargin - line.width;
}

/** Build the same rows and metrics for the script API and Canvas paint. */
export function layoutTextField(field, ctx, fitAuthoredField = false) {
  var fixedSize = fixedTextFieldSizes.get(field), baseSize = fixedSize || field;
  var width = Math.max(0, +baseSize.width || 0), height = Math.max(0, +baseSize.height || 0);
  var fitHeight = fitAuthoredField || (!!fixedSize && textFieldFitsContent(field));
  var fitWidth = fitHeight && !field.wordWrap;
  var format = field.defaultTextFormat || {};
  var letterSpacing = +format.letterSpacing;
  var baseStyle = {
    size: +format.size > 0 ? +format.size : 12,
    font: String(format.font || 'Arial'),
    bold: !!format.bold, italic: !!format.italic, underline: !!format.underline,
    kerning: format.kerning == null ? null : !!format.kerning,
    embeddedFont: field.embedFonts ? field._swoofEmbeddedFont : null,
    embeddedFontDefinitions: field.embedFonts ? field._swoofEmbeddedFontDefinitions : null,
    embeddedFontAliases: field.embedFonts ? field._swoofEmbeddedFontAliases : null,
    letterSpacing: Number.isFinite(letterSpacing) ? letterSpacing : 0,
    color: format.color != null ? format.color : field.textColor,
    password: !!(field.displayAsPassword || field.password),
  };
  var align = String(format.align || 'left').toLowerCase();
  var margin = Math.max(0, +format.leftMargin || 0), right = Math.max(0, +format.rightMargin || 0);
  var indent = +format.indent || 0, leading = +format.leading || 0;
  var state = [field.text, field._htmlTextExplicit && field.htmlText, field._htmlCondenseWhite, field.wordWrap, width, height, fitHeight,
    baseStyle.size, baseStyle.font, baseStyle.bold, baseStyle.italic, baseStyle.underline, baseStyle.color,
    baseStyle.kerning, baseStyle.embeddedFont, baseStyle.embeddedFontDefinitions, baseStyle.embeddedFontAliases, baseStyle.letterSpacing,
    align, margin, right, indent, leading, baseStyle.password, field.styleSheet, field.styleSheet?._revision];
  var cached = field._swoofTextLayout;
  if (!ctx && cached && state.every(function (value, i) { return value === cached.state[i]; })) return cached;
  ctx = ctx || getTextMeasurementContext();
  if (ctx) ctx.textBaseline = 'alphabetic';
  var paragraphs = styledTextParagraphs(field, baseStyle);
  var lines = [], position = 0, y = 0, widestLine = 0, horizontalOverflow = 0;
  var fittedWidth = 0, fittedAlignments = [];
  function measure(text, style) { return measureTextRun(ctx, text, style); }
  for (var paragraph of paragraphs) {
    var paragraphFormat = paragraph.format || {};
    var bullet = !baseStyle.password && paragraph.listStyle ? measure('\u2022', paragraph.listStyle) : null;
    var bulletAdvance = bullet ? bullet.width + measure(' ', bullet.style).width : 0;
    var leftMargin = Math.max(0, paragraphFormat.leftMargin ?? margin) + (paragraphFormat.blockIndent || 0) + bulletAdvance;
    var rightMargin = Math.max(0, paragraphFormat.rightMargin ?? right);
    var firstIndent = paragraph.continuation ? 0 : (paragraphFormat.indent ?? indent);
    var lineLeading = paragraphFormat.leading ?? leading;
    var lineAlign = width > 0 || fitWidth ? paragraph.align || paragraphFormat.align || align : 'left';
    var availableWidth = function (index) {
      return width > 0 ? Math.max(0, width - leftMargin - rightMargin - (index === 0 ? firstIndent : 0)) : Infinity;
    };
    var source = paragraph.runs.map(function (run) { return run.text; }).join('') + paragraph.terminator;
    var offset = 0, lineAdvance = 0;
    var rows = field.wordWrap && width > 0 ? wrapTextParagraph(paragraph, measure, availableWidth, paragraphFormat.tabStops)
      : [{ runs: paragraph.runs.map(function (run) {
        var measured = run.tab && !run.style.password ? measureHtmlTab(run.style, lineAdvance, paragraphFormat.tabStops, measure)
          : measure(run.text, run.style);
        measured.start = offset;
        offset += run.text.length;
        lineAdvance += measured.width;
        return measured;
      }), start: 0, end: source.length }];
    for (var ri = 0; ri < rows.length; ri++) {
      var row = rows[ri], lineWidth = 0, ascent = 0, descent = 0;
      var marker = ri === 0 && !paragraph.continuation ? bullet : null;
      var metrics = row.runs.length ? row.runs : [measure('', baseStyle)];
      for (var run of metrics) {
        lineWidth += run.width;
        ascent = Math.max(ascent, run.ascent);
        descent = Math.max(descent, run.descent);
      }
      if (marker) {
        ascent = Math.max(ascent, marker.ascent);
        descent = Math.max(descent, marker.descent);
      }
      for (var painted of row.runs) painted.start += position;
      var room = availableWidth(ri), x = leftMargin + (ri === 0 ? firstIndent : 0);
      if (lineAlign === 'justify' && ri + 1 < rows.length && !baseStyle.password) {
        lineWidth += justifyTextRow(row.runs, room - lineWidth);
      }
      var lineHeight = Math.max(1, ascent + descent + lineLeading);
      var line = { runs: row.runs, text: source.slice(row.start, row.end), start: position + row.start,
        paragraphStart: position, paragraphEnd: position + source.length,
        marker: marker, markerAdvance: bulletAdvance, x: x, y: y, width: lineWidth,
        height: lineHeight, ascent: ascent, descent: descent, leading: lineLeading };
      lines.push(line);
      if (fitWidth) {
        fittedWidth = Math.max(fittedWidth, x + lineWidth + rightMargin);
        if (lineAlign !== 'left') fittedAlignments.push({ line: line, align: lineAlign, rightMargin: rightMargin });
      } else alignTextRow(line, lineAlign, width, rightMargin);
      y += lineHeight;
      widestLine = Math.max(widestLine, lineWidth + (marker ? bulletAdvance : 0));
      horizontalOverflow = Math.max(horizontalOverflow, lineWidth - room);
    }
    position += source.length;
  }
  if (fitWidth) {
    width = fittedWidth;
    for (var entry of fittedAlignments) alignTextRow(entry.line, entry.align, width, entry.rightMargin);
  }
  if (fitHeight) height = y;
  var firstAtEnd = height > 0 ? lines.length - 1 : 0;
  while (firstAtEnd > 0 && lines[lines.length - 1].y - lines[firstAtEnd - 1].y < height) firstAtEnd--;
  return field._swoofTextLayout = {
    state: state, lines: lines, width: width, height: height,
    textWidth: widestLine, textHeight: y, maxScrollV: firstAtEnd + 1,
    maxScrollH: fitWidth || field.wordWrap ? 0 : Math.max(0, Math.ceil(horizontalOverflow)),
  };
}

export function textFirstVisibleLine(field, layout) {
  return Math.max(0, Math.min(layout.maxScrollV - 1, ((+field.scrollV || 1) | 0) - 1));
}

export function textHorizontalScroll(field, layout) {
  return Math.max(0, Math.min(layout.maxScrollH, +field._scrollH || 0));
}

export function commitAvm1CanvasTextViewport(field) {
  if (field._swoofDetached) return;
  var authored = authoredCanvasTextViewports.get(field);
  if (authored) {
    // Input or a pointer callback can write a new offset after this field was painted.
    var vertical, horizontal;
    if (Object.is(field.scrollV, authored.requestedV)) vertical = field.scrollV = authored.scrollV;
    if (Object.is(field.scrollH, authored.requestedH)) horizontal = field.scrollH = authored.scrollH;
    commitAvm1TextFieldScroll(field, vertical, horizontal);
  } else if (field._swoofTextLayout) {
    var layout = field._swoofTextLayout;
    commitAvm1TextFieldScroll(field, textFirstVisibleLine(field, layout) + 1, textHorizontalScroll(field, layout));
  }
}

export function scrollCanvasText(field, delta) {
  if (field.type !== TextFieldType.DYNAMIC || !field.multiline || !field.mouseWheelEnabled || field.selectable === false) return false;
  var limit = authoredCanvasTextViewports.get(field)?.maxScrollV ?? field._swoofTextLayout?.maxScrollV;
  if (!(limit > 1)) return false;
  var previous = Math.max(1, Math.min(limit, (+field.scrollV || 1) | 0));
  var next = Math.max(1, Math.min(limit, previous - delta));
  if (next === previous) return false;
  field.scrollV = next;
  if (field._swoofAvm1TextField) commitAvm1TextFieldScroll(field, next);
  else {
    try { field.dispatchEvent(new Event(Event.SCROLL, false, false)); } catch (_) {}
  }
  return true;
}

/** AIR mouseWheelHorizontal → scrollH (pixels). One Flash notch ≈ 40 CSS px. */
export function scrollCanvasTextHorizontal(field, delta) {
  if (field.type !== TextFieldType.DYNAMIC || field.wordWrap || !field.mouseWheelEnabled || field.selectable === false) {
    return false;
  }
  var authored = authoredCanvasTextViewports.get(field);
  var limit = authored?.maxScrollH;
  if (limit == null) limit = (field._swoofTextLayout || layoutTextField(field)).maxScrollH;
  if (!(limit > 0)) return false;
  var step = 40;
  var previous = Math.max(0, Math.min(limit, +field._scrollH || 0));
  var next = Math.max(0, Math.min(limit, previous - delta * step));
  if (next === previous) return false;
  field.scrollH = next;
  if (field._swoofAvm1TextField) commitAvm1TextFieldScroll(field, undefined, next);
  else {
    try { field.dispatchEvent(new Event(Event.SCROLL, false, false)); } catch (_) {}
  }
  return true;
}

export function textPaintColor(ranges, index, color) {
  var low = 0, high = ranges?.length || 0;
  while (low < high) {
    var middle = (low + high) >>> 1, range = ranges[middle];
    if (index < range.start) high = middle;
    else if (index >= range.end) low = middle + 1;
    else { color = range.color; break; }
  }
  return typeof color === 'string' ? color : cssColor(color, 1);
}

export function paintRangedDeviceText(ctx, run, x, y, ranges, color) {
  var start = 0, index = 0, segment = '', segmentColor = textPaintColor(ranges, run.start, color);
  for (var character of run.text) {
    var characterColor = textPaintColor(ranges, run.start + index, color);
    if (characterColor !== segmentColor) {
      ctx.fillStyle = segmentColor;
      ctx.fillText(segment, x + textRunAdvance(run, start, ctx), y);
      start = index;
      segment = '';
      segmentColor = characterColor;
    }
    segment += run.style.password ? '*' : character;
    index += character.length;
  }
  ctx.fillStyle = segmentColor;
  ctx.fillText(segment, x + textRunAdvance(run, start, ctx), y);
}

export function paintTextGlyphRun(ctx, run, x, baseline, appliedColor, colorRanges) {
  var color = appliedColor ?? run.style.color;
  ctx.fillStyle = textPaintColor(null, 0, color);
  if (run.tab || paintEmbeddedTextRun(ctx, run, x, baseline, colorRanges, color)) return;
  setTextRunFont(ctx, run.style);
  if (run.spacedGlyphs) {
    for (var glyph of run.spacedGlyphs) {
      if (colorRanges) ctx.fillStyle = textPaintColor(colorRanges, run.start + glyph.index, color);
      ctx.fillText(glyph.text, x + glyph.x, baseline - run.ascent);
    }
  } else if (colorRanges && run.text.length) {
    paintRangedDeviceText(ctx, run, x, baseline - run.ascent, colorRanges, color);
  } else ctx.fillText(run.displayText ?? run.text, x, baseline - run.ascent);
}

/** Paint plain or a small supported htmlText subset into the Canvas display tree. */
export function paintTextField(ctx, field, fitAuthoredField, appliedColor, colorRanges = textFieldColorRanges.get(field)) {
  field._swoofLinkRegions = [];
  ctx.save();
  var layout = layoutTextField(field, ctx, fitAuthoredField);
  var width = layout.width, height = layout.height;
  if (field.background && width && height) { ctx.fillStyle = cssColor(field.backgroundColor, 1); ctx.fillRect(0, 0, width, height); }
  if (field.border && width && height) { ctx.strokeStyle = cssColor(field.borderColor, 1); ctx.lineWidth = 1; ctx.strokeRect(0.5, 0.5, Math.max(0, width - 1), Math.max(0, height - 1)); }
  ctx.textBaseline = 'top';
  if (width > 0 && height > 0) { ctx.beginPath(); ctx.rect(0, 0, width, height); ctx.clip(); }
  var first = textFirstVisibleLine(field, layout);
  field.scrollV = first + 1;
  field.scrollH = textHorizontalScroll(field, layout);
  for (var i = first; i < layout.lines.length; i++) {
    var line = layout.lines[i];
    var y = line.y - layout.lines[first].y;
    if (height > 0 && y >= height) break;
    var x = line.x - field.scrollH;
    var baseline = y + line.ascent;
    if (line.marker) paintTextGlyphRun(ctx, line.marker, x - line.markerAdvance, baseline, appliedColor);
    for (var run of line.runs) {
      var runY = baseline - run.ascent;
      paintTextGlyphRun(ctx, run, x, baseline, appliedColor, colorRanges);
      if (run.style.underline && ctx.fillRect) ctx.fillRect(x, runY + run.style.size + 1, run.width, Math.max(1, run.style.size / 16));
      if (!run.style.password && run.style.href && run.width > 0) {
        var linkX = Math.max(0, x), linkY = Math.max(0, y);
        var linkRight = width > 0 ? Math.min(width, x + run.width) : x + run.width;
        var linkBottom = height > 0 ? Math.min(height, y + line.height) : y + line.height;
        if (linkRight > linkX && linkBottom > linkY) field._swoofLinkRegions.push({
          x: linkX, y: linkY, width: linkRight - linkX, height: linkBottom - linkY,
          href: run.style.href, target: run.style.target || '',
        });
      }
      x += run.width;
    }
  }
  ctx.restore();
}

export var authoredTextFields = new WeakMap();
export var authoredCanvasTextViewports = new WeakMap();
export function authoredTextFormatNumber(value, fallback = 0) {
  var number = +(value ?? fallback);
  return Number.isFinite(number) ? number : fallback;
}
export function authoredTextBounds(bounds, clip) {
  if (!bounds || !(clip?._swoofAuthoredText || clip?._swoofAvm1TextField)) return bounds;
  var width = +clip.width, height = +clip.height;
  width = Number.isFinite(width) ? Math.max(0, width) : bounds.w;
  height = Number.isFinite(height) ? Math.max(0, height) : bounds.h;
  var x = bounds.x;
  if (textFieldUsesCenteredAutoSize(clip)) {
    var fixedWidth = +(fixedTextFieldSizes.get(clip)?.width ?? bounds.w);
    if (Number.isFinite(fixedWidth)) x = (x || 0) + (Math.max(0, fixedWidth) - width) / 2;
  }
  return x === bounds.x && width === bounds.w && height === bounds.h ? bounds : { x: x, y: bounds.y, w: width, h: height };
}

export function paintAuthoredText(ctx, info, matrix, clip, content, html, font, fontDefinitions,
  bounds = authoredTextBounds(info.bounds, clip)) {
  if (!bounds) return false;
  var liveTextField = clip?._swoofAuthoredText || clip?._swoofAvm1TextField;
  var wordWrap = liveTextField ? clip.wordWrap : info.wordWrap;
  var fitAuthoredField = (liveTextField && textFieldFitsContent(clip)) ||
    (info.autoSize === true && info.readOnly && !wordWrap && clip?.type !== TextFieldType.INPUT);
  var canPaintWidth = bounds.w > 0 || (fitAuthoredField && !wordWrap);
  var canPaintHeight = bounds.h > 0 || fitAuthoredField;
  if (bounds !== info.bounds && !(canPaintWidth && canPaintHeight)) {
    authoredCanvasTextViewports.delete(clip);
    return true;
  }
  var field = authoredTextFields.get(info);
  if (!field) {
    field = new TextField();
    authoredTextFields.set(info, field);
  }
  field.width = bounds.w;
  field.height = bounds.h;
  field.background = liveTextField ? clip.background : false;
  field.backgroundColor = liveTextField ? clip.backgroundColor : 0xffffff;
  field.border = liveTextField ? clip.border : info.border;
  field.borderColor = liveTextField ? clip.borderColor : 0;
  field.multiline = info.multiline;
  field.wordWrap = wordWrap;
  field.styleSheet = clip?.styleSheet;
  field.displayAsPassword = !!(clip?.password ?? clip?.displayAsPassword ?? info.password);
  field._swoofEmbeddedFont = font;
  field._swoofEmbeddedFontDefinitions = fontDefinitions;
  field.embedFonts = !!font && clip?.embedFonts !== false;
  var format = field.defaultTextFormat;
  var deviceFont = !field.embedFonts && clip?.defaultTextFormat?.font;
  format.font = deviceFont || info.font || 'Arial';
  var liveFontSize = +clip?.defaultTextFormat?.size;
  format.size = Number.isFinite(liveFontSize) && liveFontSize > 0 ? liveFontSize : (info.fontSize || 12);
  format.color = clip?.textColor ?? info.color;
  format.bold = field.embedFonts ? null : (clip?.defaultTextFormat?.bold ?? info.bold);
  format.italic = field.embedFonts ? null : (clip?.defaultTextFormat?.italic ?? info.italic);
  format.align = clip?.defaultTextFormat?.align || info.align;
  format.leftMargin = authoredTextFormatNumber(clip?.defaultTextFormat?.leftMargin, info.leftMargin);
  format.rightMargin = authoredTextFormatNumber(clip?.defaultTextFormat?.rightMargin, info.rightMargin);
  format.indent = authoredTextFormatNumber(clip?.defaultTextFormat?.indent, info.indent);
  var leading = +(clip?.defaultTextFormat?.leading ?? info.leading ?? 0);
  format.leading = Number.isFinite(leading) ? leading : (info.leading || 0);
  format.kerning = clip?.defaultTextFormat?.kerning;
  format.letterSpacing = clip?.defaultTextFormat?.letterSpacing;
  var requestedH = clip?.scrollH, requestedV = clip?.scrollV;
  field.scrollH = requestedH ?? clip?.hscroll ?? 0;
  field.scrollV = requestedV ?? clip?.scroll ?? 1;
  if (html) {
    field.condenseWhite = !!clip?._htmlCondenseWhite;
    if (!field._htmlTextExplicit || field.htmlText !== content || field._htmlCondenseWhite !== field.condenseWhite) {
      field.htmlText = content;
    }
  } else if (field._htmlTextExplicit || field.text !== content) field.text = content;
  ctx.save();
  try {
    ctx.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.tx / 20, matrix.ty / 20);
    ctx.translate(bounds.x || 0, bounds.y || 0);
    var colorRanges = !html && content === clip?.text ? textFieldColorRanges.get(clip) : undefined;
    paintTextField(ctx, field, fitAuthoredField, clip?._swoofAppliedTextColor, colorRanges);
    if (clip instanceof TextField) authoredCanvasTextViewports.set(clip, {
      requestedV: requestedV, requestedH: requestedH, scrollV: field.scrollV, scrollH: field.scrollH,
      maxScrollV: field._swoofTextLayout.maxScrollV,
      maxScrollH: field._swoofTextLayout.maxScrollH,
    });
  } finally { ctx.restore(); }
  return true;
}

