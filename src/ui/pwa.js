export function setupPWA() {
  const install = document.getElementById('install-app'),
    update = document.getElementById('update-app'),
    status = document.getElementById('install-status');
  let prompt = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    prompt = e;
    install.hidden = false;
  });
  install.onclick = async () => {
    if (!prompt) return;
    try {
      await prompt.prompt();
      await prompt.userChoice;
    } catch {}
    prompt = null;
    install.hidden = true;
  };
  window.addEventListener('appinstalled', () => {
    install.hidden = true;
    status.textContent = 'Installed';
  });
  if (!isSecureContext || !('serviceWorker' in navigator)) return;
  // The dev worker is network-only; a production build injects a complete
  // revisioned precache of modules, workers, textures and animations.
  const base = new URL(import.meta.env.BASE_URL, location.href);
  navigator.serviceWorker
    .register(new URL('sw.js', base), { scope: base.href, updateViaCache: 'none' })
    .then(reg => {
      function offer() {
        if (reg.waiting && navigator.serviceWorker.controller) update.hidden = false;
      }
      offer();
      reg.addEventListener('updatefound', () => {
        reg.installing?.addEventListener('statechange', offer);
      });
      update.onclick = () => {
        if (!reg.waiting) return;
        let reloaded = false;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (!reloaded) {
            reloaded = true;
            location.reload();
          }
        });
        reg.waiting.postMessage('activate-update');
      };
    })
    .catch(e => console.warn('PWA registration:', e));
}
