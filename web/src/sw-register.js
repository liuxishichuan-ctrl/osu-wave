// Register the service worker and surface updates to the user.
export function registerSW(onUpdate) {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return
  const url = import.meta.env.BASE_URL + 'sw.js'
  // Reload only when the user accepted an update. The very first install also
  // fires controllerchange (clients.claim) and must not interrupt the user.
  let accepted = false, reloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!accepted || reloading) return
    reloading = true
    location.reload()
  })
  navigator.serviceWorker.register(url, { scope: import.meta.env.BASE_URL }).then(reg => {
    const prompt = worker => onUpdate(() => { accepted = true; worker.postMessage({ type: 'SKIP_WAITING' }) })
    if (reg.waiting && navigator.serviceWorker.controller) prompt(reg.waiting)
    reg.addEventListener('updatefound', () => {
      const w = reg.installing
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) prompt(w)
      })
    })
    // iOS keeps PWAs suspended for a long time; check for updates on resume.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && navigator.onLine) reg.update().catch(() => {})
    })
  }).catch(() => { /* offline-first is best effort */ })
}
