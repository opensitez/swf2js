export function regularPolygonPoints(type, width, height) {
  const isStar = type === 'star';
  const count = { triangle: 3, diamond: 4, pentagon: 5, star: 10 }[type] ?? 6;
  return Array.from({ length: count }, (_, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI * 2) / count;
    const radius = isStar && index % 2 ? 0.42 : 0.88;
    return {
      x: Math.cos(angle) * width * 0.5 * radius,
      y: Math.sin(angle) * height * 0.5 * radius,
    };
  });
}

export function drawVectorGeometry(graphics, element, pose) {
  const { width, height } = pose;
  const left = -width / 2;
  const top = -height / 2;
  if (element.type === 'rectangle') {
    graphics.drawRect(left, top, width, height);
  } else if (element.type === 'roundedRectangle') {
    graphics.drawRoundRect(left, top, width, height, Math.min(20, width * 0.15, height * 0.15));
  } else if (element.type === 'circle') {
    graphics.drawCircle(0, 0, Math.min(width, height) / 2);
  } else if (element.type === 'ellipse') {
    graphics.drawEllipse(left, top, width, height);
  } else if (element.type === 'line') {
    graphics.moveTo(left, 0);
    graphics.lineTo(-left, 0);
  } else if (element.type === 'curve') {
    graphics.moveTo(left, height * 0.2);
    graphics.cubicCurveTo(-width * 0.15, -height * 0.7, width * 0.15, height * 0.7, -left, -height * 0.2);
  } else if (element.type === 'path') {
    const points = pose.points;
    if (!points?.length) return;
    const subpaths = element.closed ? pose.subpaths ?? [] : [];
    // Compound paths (holes) fill with the even-odd rule, like SWF shapes and glyphs.
    if (subpaths.length && graphics.drawPath) graphics.drawPath([], [], 'evenOdd');
    drawContour(graphics, points, element.closed);
    for (const contour of subpaths) drawContour(graphics, contour, true);
  } else {
    const points = regularPolygonPoints(element.type, width, height);
    graphics.moveTo(points[0].x, points[0].y);
    points.slice(1).forEach(point => graphics.lineTo(point.x, point.y));
    graphics.lineTo(points[0].x, points[0].y);
  }
}

function drawContour(graphics, points, closed) {
  graphics.moveTo(points[0].x, points[0].y);
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    graphics.cubicCurveTo(
      previous.x + previous.handleOut.x, previous.y + previous.handleOut.y,
      current.x + current.handleIn.x, current.y + current.handleIn.y,
      current.x, current.y,
    );
  }
  if (closed && points.length > 1) {
    const last = points[points.length - 1];
    const first = points[0];
    graphics.cubicCurveTo(
      last.x + last.handleOut.x, last.y + last.handleOut.y,
      first.x + first.handleIn.x, first.y + first.handleIn.y,
      first.x, first.y,
    );
  }
}

const KAPPA = 0.5522847498307936; // Cubic control distance for a quarter ellipse.

/**
 * The authored geometry as absolute SVG path data with `transform` applied to every point.
 * Rectangles and ellipses are written as lines and cubics, so any affine transform is exact.
 * Used to combine several shapes (a symbol used as a mask) into one clip path.
 */
export function transformedVectorPathData(element, pose, transform) {
  const parts = [];
  const point = (x, y) => `${transform.a * x + transform.c * y + transform.tx} ${transform.b * x + transform.d * y + transform.ty}`;
  const moveTo = (x, y) => parts.push(`M${point(x, y)}`);
  const lineTo = (x, y) => parts.push(`L${point(x, y)}`);
  const cubicCurveTo = (x1, y1, x2, y2, x, y) => parts.push(`C${point(x1, y1)} ${point(x2, y2)} ${point(x, y)}`);
  // A quarter ellipse from (x0, y0) to (x1, y1), turning around the corner (cornerX, cornerY).
  const quarter = (x0, y0, cornerX, cornerY, x1, y1) => cubicCurveTo(
    x0 + (cornerX - x0) * KAPPA, y0 + (cornerY - y0) * KAPPA, x1 + (cornerX - x1) * KAPPA, y1 + (cornerY - y1) * KAPPA, x1, y1);
  const ellipse = (cx, cy, rx, ry) => {
    moveTo(cx + rx, cy);
    quarter(cx + rx, cy, cx + rx, cy + ry, cx, cy + ry);
    quarter(cx, cy + ry, cx - rx, cy + ry, cx - rx, cy);
    quarter(cx - rx, cy, cx - rx, cy - ry, cx, cy - ry);
    quarter(cx, cy - ry, cx + rx, cy - ry, cx + rx, cy);
    parts.push('Z');
  };
  drawVectorGeometry({
    moveTo, lineTo, cubicCurveTo,
    drawRect(x, y, w, h) {
      moveTo(x, y); lineTo(x + w, y); lineTo(x + w, y + h); lineTo(x, y + h); parts.push('Z');
    },
    drawCircle: (x, y, r) => ellipse(x, y, r, r),
    drawEllipse: (x, y, w, h) => ellipse(x + w / 2, y + h / 2, w / 2, h / 2),
    drawRoundRect(x, y, w, h, diameter) {
      const r = diameter / 2;
      moveTo(x + r, y);
      lineTo(x + w - r, y); quarter(x + w - r, y, x + w, y, x + w, y + r);
      lineTo(x + w, y + h - r); quarter(x + w, y + h - r, x + w, y + h, x + w - r, y + h);
      lineTo(x + r, y + h); quarter(x + r, y + h, x, y + h, x, y + h - r);
      lineTo(x, y + r); quarter(x, y + r, x, y, x + r, y);
      parts.push('Z');
    },
  }, element, pose);
  return parts.join(' ');
}

// Replay the authored geometry as SVG path data for Canvas clipping and native inputs.
export function vectorMaskPath(element, pose, matrix) {
  const parts = [];
  function ellipse(cx, cy, rx, ry) {
    parts.push(`M${cx - rx} ${cy}a${rx} ${ry} 0 1 0 ${2 * rx} 0a${rx} ${ry} 0 1 0 ${-2 * rx} 0Z`);
  }
  drawVectorGeometry({
    moveTo: (x, y) => parts.push(`M${x} ${y}`),
    lineTo: (x, y) => parts.push(`L${x} ${y}`),
    cubicCurveTo: (...coords) => parts.push('C' + coords.join(' ')),
    drawRect: (x, y, w, h) => parts.push(`M${x} ${y}h${w}v${h}h${-w}Z`),
    drawCircle: (x, y, r) => ellipse(x, y, r, r),
    drawEllipse: (x, y, w, h) => ellipse(x + w / 2, y + h / 2, w / 2, h / 2),
    drawRoundRect(x, y, w, h, diameter) {
      const r = diameter / 2;
      const arc = `a${r} ${r} 0 0 1 `;
      parts.push(`M${x + r} ${y}h${w - diameter}${arc}${r} ${r}v${h - diameter}${arc}${-r} ${r}`,
        `h${diameter - w}${arc}${-r} ${-r}v${diameter - h}${arc}${r} ${-r}Z`);
    },
  }, element, pose);
  const data = parts.join(' ');
  const stagePath = new Path2D();
  stagePath.addPath(new Path2D(data), { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.tx, f: matrix.ty });
  return { data, matrix, stagePath };
}
