// Store committed authoring states. Scrubbing only updates the view associated
// with the current document, so it never consumes an undo step.
export function createHistory(limit = 64) {
  const entries = [];
  let cursor = -1;
  // Changes whenever the current document changes (a new state, undo, redo, reset), so callers
  // can skip document-wide work, such as unsaved-change checks, when nothing was edited.
  let version = 0;

  function record(project, view) {
    // Media bytes and imported scripts are immutable. Share them across edits instead of
    // serializing a song or a game script per undo step.
    const { assets, scripts, ...content } = project;
    const document = JSON.stringify(content);
    const previous = entries[cursor];
    const same = (a, b) => a?.length === b?.length && (a ?? []).every((item, i) => item === b[i]);
    if (previous?.document === document && same(assets, previous.assets) && same(scripts, previous.scripts)) {
      entries[cursor].view = view;
      return;
    }
    entries.splice(cursor + 1);
    entries.push({ document, assets: assets?.slice(), scripts: scripts?.slice(), view });
    if (entries.length > limit) entries.shift();
    cursor = entries.length - 1;
    version++;
  }

  function updateView(view) {
    if (entries[cursor]) entries[cursor].view = view;
  }

  function canMove(direction) {
    const next = cursor + direction;
    return next >= 0 && next < entries.length;
  }

  function move(direction) {
    if (!canMove(direction)) return null;
    const entry = entries[cursor += direction];
    version++;
    const project = JSON.parse(entry.document);
    if (entry.assets) project.assets = entry.assets.slice();
    if (entry.scripts) project.scripts = entry.scripts.slice();
    return { project, ...entry.view };
  }

  // Forget every step, for example after opening a different project.
  function reset() {
    entries.length = 0;
    cursor = -1;
    version++;
  }

  return { record, updateView, canMove, move, reset, get version() { return version; } };
}
