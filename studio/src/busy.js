// App-wide busy indicator for long operations (converting a SWF, opening a project, building a
// preview). The spinner turns with a CSS transform animation, which the browser runs off the main
// thread, so it keeps moving while the editor is busy building a large project.
const indicator = document.querySelector('#busy-indicator');
const label = document.querySelector('#busy-label');
const active = [];

function update() {
  const current = active.at(-1);
  indicator.hidden = !current;
  label.textContent = current?.message ?? '';
  document.body.toggleAttribute('aria-busy', !!current);
}

/** Show `message` until the returned function is called. Calls may nest. */
export function startBusy(message) {
  const entry = { message };
  active.push(entry);
  update();
  return () => {
    const index = active.indexOf(entry);
    if (index >= 0) active.splice(index, 1);
    update();
  };
}

/** Run `task` with the indicator shown, after letting the browser paint it first. */
export async function whileBusy(message, task) {
  const stop = startBusy(message);
  try {
    await nextPaint();
    return await task();
  } finally {
    stop();
  }
}

/** Resolve after the browser has painted, so heavy synchronous work starts with the indicator visible. */
export function nextPaint() {
  return new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
}
