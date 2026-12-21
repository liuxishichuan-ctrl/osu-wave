// Artwork: lazy loading from IndexedDB with a bounded object-URL cache,
// and thumbnail generation at import time to save storage.

const cache = new Map() // id -> url
const MAX = 400

export function coverCache(store) {
  const pending = new Map()
  async function url(id) {
    if (cache.has(id)) { const u = cache.get(id); cache.delete(id); cache.set(id, u); return u }
    if (pending.has(id)) return pending.get(id)
    const p = store.cover(id).then(rec => {
      pending.delete(id)
      if (!rec) return null
      const u = URL.createObjectURL(new Blob([rec.data], { type: rec.type }))
      cache.set(id, u)
      if (cache.size > MAX) { const [k, old] = cache.entries().next().value; cache.delete(k); URL.revokeObjectURL(old) }
      return u
    }).catch(() => { pending.delete(id); return null })
    pending.set(id, p)
    return p
  }
  const io = 'IntersectionObserver' in window ? new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); fill(e.target) }
  }, { rootMargin: '300px' }) : null
  async function fill(el) {
    const u = await url(el.dataset.cover)
    if (u && el.isConnected) { el.style.backgroundImage = `url("${u}")`; el.classList.add('has') }
  }
  return {
    url,
    /** Lazily paint a background-image onto el for track id. */
    attach(el, track) {
      if (!track?.hasCover) return el
      el.dataset.cover = track.id
      if (io) io.observe(el); else fill(el)
      return el
    },
    forget(id) { const u = cache.get(id); if (u) { URL.revokeObjectURL(u); cache.delete(id) } }
  }
}

/** Downscale a background to ≤ edge px JPEG. Returns null if decoding fails. */
export async function thumbnail(bytes, type, edge = 640) {
  try {
    const blob = new Blob([bytes], { type })
    let bmp, w, hgt
    if ('createImageBitmap' in window) {
      bmp = await createImageBitmap(blob)
      w = bmp.width; hgt = bmp.height
    } else {
      bmp = await new Promise((res, rej) => {
        const img = new Image(); const u = URL.createObjectURL(blob)
        img.onload = () => { URL.revokeObjectURL(u); res(img) }; img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('decode')) }
        img.src = u
      })
      w = bmp.naturalWidth; hgt = bmp.naturalHeight
    }
    if (!w || !hgt) return null
    // Square crop from the centre: osu! backgrounds are 16:9, covers are square.
    const side = Math.min(w, hgt)
    const out = Math.min(edge, side)
    const c = document.createElement('canvas')
    c.width = c.height = out
    c.getContext('2d').drawImage(bmp, (w - side) / 2, (hgt - side) / 2, side, side, 0, 0, out, out)
    bmp.close?.()
    const jpg = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82))
    if (!jpg) return null
    return { data: await jpg.arrayBuffer(), type: 'image/jpeg' }
  } catch { return null }
}
