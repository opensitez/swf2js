// Rulers measure artboard coordinates, including the visible pasteboard outside the stage.
export function installStageGuides(viewport, stage) {
  const mat = stage.parentElement;
  const horizontal = document.querySelector('#ruler-x');
  const vertical = document.querySelector('#ruler-y');
  const grid = document.querySelector('#stage-grid');
  const badge = document.querySelector('#preview-badge');
  let pointer = null;
  let pending = false;

  function drawAxis(canvas, verticalAxis, origin, scale, step) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(rect.width * dpr), h = Math.round(rect.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    const length = verticalAxis ? rect.height : rect.width;
    const offset = origin - (verticalAxis ? rect.top : rect.left);
    const minor = step * scale / 5;
    const style = getComputedStyle(canvas);
    ctx.strokeStyle = style.getPropertyValue('--control-border');
    ctx.fillStyle = style.color;
    ctx.font = '9px ui-monospace, monospace';
    ctx.beginPath();
    for (let tick = Math.ceil(-offset / minor); tick <= Math.floor((length - offset) / minor); tick++) {
      const pos = Math.round(offset + tick * minor) + 0.5;
      const major = tick % 5 === 0;
      const mark = major ? 7 : 3;
      if (verticalAxis) {
        ctx.moveTo(rect.width - mark, pos);
        ctx.lineTo(rect.width, pos);
      } else {
        ctx.moveTo(pos, rect.height - mark);
        ctx.lineTo(pos, rect.height);
      }
      if (major) {
        ctx.save();
        if (verticalAxis) {
          ctx.translate(9, pos - 3);
          ctx.rotate(-Math.PI / 2);
        } else ctx.translate(pos + 3, 10);
        ctx.fillText(String(tick / 5 * step), 0, 0);
        ctx.restore();
      }
    }
    ctx.stroke();
    if (pointer) {
      ctx.fillStyle = style.getPropertyValue('--playhead');
      const pos = verticalAxis ? pointer.y - rect.top : pointer.x - rect.left;
      if (verticalAxis) ctx.fillRect(0, pos, rect.width, 1);
      else ctx.fillRect(pos, 0, 1, rect.height);
    }
  }

  function draw() {
    pending = false;
    const bounds = stage.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const scale = bounds.width / stage.width;
    const unit = 10 ** Math.floor(Math.log10(60 / scale));
    const step = [1, 2, 5, 10].find(n => n * unit * scale >= 60) * unit;
    drawAxis(horizontal, false, bounds.left, scale, step);
    drawAxis(vertical, true, bounds.top, bounds.height / stage.height, step);
    mat.style.setProperty('--grid-x', step * scale / 5 + 'px');
    mat.style.setProperty('--grid-y', step * bounds.height / stage.height / 5 + 'px');
  }
  function schedule() {
    if (!pending) requestAnimationFrame(draw);
    pending = true;
  }
  function updateGrid() {
    grid.disabled = !badge.hidden;
    const enabled = grid.getAttribute('aria-pressed') === 'true';
    grid.title = enabled ? 'Hide stage grid' : 'Show stage grid';
    mat.classList.toggle('show-grid', enabled && !grid.disabled);
  }
  grid.addEventListener('click', () => {
    grid.setAttribute('aria-pressed', String(grid.getAttribute('aria-pressed') !== 'true'));
    updateGrid();
  });
  viewport.addEventListener('pointermove', e => {
    pointer = { x: e.clientX, y: e.clientY };
    schedule();
  });
  viewport.addEventListener('pointerleave', () => { pointer = null; schedule(); });
  viewport.addEventListener('scroll', schedule, { passive: true });
  document.addEventListener('swoof:stage-fit', schedule);
  const resize = new ResizeObserver(schedule);
  resize.observe(viewport);
  resize.observe(stage);
  new MutationObserver(schedule).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  new MutationObserver(updateGrid).observe(badge, { attributeFilter: ['hidden'] });
  updateGrid();
  schedule();
}
