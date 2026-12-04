export function externalResourcesMode(value = 'disallow') {
  if (!['disallow', 'prompt', 'allow'].includes(value)) {
    throw new Error('External resources must be disallow, prompt, or allow');
  }
  return value;
}

// Serialized into prompt-mode HTML. Keep the movie scripts inert until a choice is made.
export function chooseMovieNetwork() {
  const dialog = document.querySelector('#external-prompt');
  const template = document.querySelector('#movie-scripts');
  async function start(allow) {
    if (!dialog.open) return;
    dialog.close();
    dialog.remove();
    document.querySelector('meta[name="swoof-external-resources"]').content = allow ? 'allow' : 'disallow';
    if (!allow) {
      const policy = document.createElement('meta');
      policy.httpEquiv = 'Content-Security-Policy';
      policy.content = template.dataset.localPolicy;
      document.head.append(policy);
    }
    for (const source of template.content.querySelectorAll('script')) {
      const script = document.createElement('script');
      if (source.type) script.type = source.type;
      script.src = source.getAttribute('src');
      await new Promise((resolve, reject) => {
        script.onload = resolve;
        script.onerror = reject;
        document.body.append(script);
      });
    }
    template.remove();
  }
  dialog.addEventListener('cancel', event => { event.preventDefault(); start(false); });
  dialog.querySelector('[value="disallow"]').onclick = () => start(false);
  dialog.querySelector('[value="allow"]').onclick = () => start(true);
  dialog.showModal();
}
