// Capture the host's choice before ActionScript runs, including in companion movies.
let mode;
let directory;
let linkChoice = 'ask';
const logged = new Set();

export function installMovieNetwork() {
  if (mode !== undefined) return;
  const meta = globalThis.document?.querySelector?.('meta[name="swoof-external-resources"]');
  mode = meta?.content === 'allow' ? 'allow' : 'disallow';
  try { directory = new URL('.', globalThis.location.href); } catch {}
}

export function movieNetworkActive() { return mode !== undefined; }

// A sandboxed HTTP preview has an opaque origin. Request its packaged media with CORS
// so canvas pixel access and Web Audio still work.
export function needsMovieAssetCors(value) {
  if (globalThis.origin !== 'null' || !directory || !/^https?:$/.test(directory.protocol)) return false;
  try { return new URL(value, directory).origin === directory.origin; } catch { return false; }
}

function movieUrl(value) {
  try {
    const url = new URL(String(value), globalThis.location?.href);
    if (!url.username && !url.password) return url;
  } catch {}
}

function addressScope(url) {
  if (!url) return 'blocked';
  const http = url.protocol === 'https:' || url.protocol === 'http:';
  if ((http || url.protocol === 'file:') && directory && url.protocol === directory.protocol && url.host === directory.host) {
    if (http && globalThis.origin !== 'null') return 'local';
    return url.pathname.startsWith(directory.pathname) && !/%2f|%5c/i.test(url.pathname) ? 'local' : 'blocked';
  }
  return http ? 'external' : 'blocked';
}

export function allowMovieRequest(value, kind) {
  if (!movieNetworkActive()) return true;
  const url = movieUrl(value);
  if (kind !== 'navigation' && kind !== 'unmapped SWF' &&
      (url?.protocol === 'data:' || url?.protocol === 'blob:')) return true;
  const scope = addressScope(url);
  if (scope === 'local' || scope === 'external' && mode === 'allow') return true;
  return logBlocked(kind, url?.origin || '(unsupported address)');
}

// Only the first external link is held while the viewer decides. A movie can
// issue many calls in one frame. Never replace the displayed URL or queue a burst of tabs.
export function requestMovieNavigation(value, open) {
  if (!movieNetworkActive()) return open(value);
  const url = movieUrl(value);
  const scope = addressScope(url);
  if (scope === 'local') return open(url.href);
  if (scope === 'blocked' || linkChoice === 'block') return logBlocked('navigation', url?.origin || '(unsupported address)');
  if (linkChoice === 'allow') return open(url.href);
  if (linkChoice === 'pending') return;
  const dialog = globalThis.document?.getElementById('movie-link-prompt');
  if (!dialog?.showModal) return logBlocked('navigation', url.origin);

  linkChoice = 'pending';
  dialog.querySelector('bdi').textContent = url.href;
  function decide(allow) {
    if (linkChoice !== 'pending') return;
    linkChoice = allow ? 'allow' : 'block';
    dialog.close();
    dialog.remove();
    if (allow) open(url.href);
    else logBlocked('navigation', url.origin);
  }
  dialog.querySelector('[value="block"]').onclick = event => { if (event.isTrusted) decide(false); };
  dialog.querySelector('[value="allow"]').onclick = event => { if (event.isTrusted) decide(true); };
  dialog.oncancel = event => { event.preventDefault(); decide(false); };
  dialog.showModal();
}

function logBlocked(kind, destination) {
  const key = kind + ' ' + destination;
  if (logged.size < 128 && !logged.has(key)) {
    logged.add(key);
    globalThis.console?.info?.('Swoof blocked ' + kind + ' to ' + destination);
  }
  return false;
}
