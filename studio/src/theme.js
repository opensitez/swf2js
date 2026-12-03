// Resolve the workspace palette before the stylesheet paints the first frame.
(() => {
  const storageKey = 'swoof-studio.theme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  const preference = value => value === 'light' || value === 'dark' ? value : 'system';
  let mode = 'system';
  let control;
  try {
    mode = preference(localStorage.getItem(storageKey));
  } catch {
    // The theme can still be changed for this tab when storage is unavailable.
  }

  function apply() {
    const resolved = mode === 'system' ? (system.matches ? 'dark' : 'light') : mode;
    document.documentElement.dataset.theme = resolved;
    if (control) {
      control.value = mode;
      control.title = mode === 'system' ? `Editor theme follows system (${resolved})` : `Editor theme · ${mode}`;
    }
  }

  apply();
  system.addEventListener('change', apply);
  window.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return;
    mode = preference(event.newValue);
    apply();
  });
  document.addEventListener('DOMContentLoaded', () => {
    control = document.getElementById('editor-theme');
    apply();
    control.addEventListener('change', () => {
      mode = preference(control.value);
      apply();
      try {
        localStorage.setItem(storageKey, mode);
      } catch {
        // Keep the selected theme in memory for this session.
      }
    });
  });
})();
