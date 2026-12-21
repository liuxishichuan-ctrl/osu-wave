// Tiny DOM helpers. User-provided text is always set via textContent.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue
    if (k === 'class') el.className = v
    else if (k === 'html') el.innerHTML = v // only for static icon markup
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
    else if (k in el && typeof v !== 'string') el[k] = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  append(el, children)
  return el
}

/** Replace children, skipping null/false and flattening arrays. */
export function put(el, ...children) { el.replaceChildren(); append(el, children); return el }

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue
    el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  }
}

const P = d => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`
const F = d => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">${d}</svg>`

export const icons = {
  home: P('<path d="M3 11 12 4l9 7"/><path d="M5 10v10h14V10"/>'),
  library: P('<path d="M5 4v16M10 4v16M15 5l4 15"/>'),
  search: P('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  playlist: P('<path d="M4 6h12M4 11h12M4 16h7"/><circle cx="17" cy="17" r="3"/><path d="M20 17V7"/>'),
  settings: P('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  play: F('<path d="M7 4.5v15a1 1 0 0 0 1.5.9l12-7.5a1 1 0 0 0 0-1.8l-12-7.5A1 1 0 0 0 7 4.5z"/>'),
  pause: F('<rect x="6" y="4" width="4" height="16" rx="1.2"/><rect x="14" y="4" width="4" height="16" rx="1.2"/>'),
  next: F('<path d="M5 5.5v13a1 1 0 0 0 1.5.8l9.5-6.5a1 1 0 0 0 0-1.6L6.5 4.7A1 1 0 0 0 5 5.5z"/><rect x="17" y="5" width="2.5" height="14" rx="1"/>'),
  prev: F('<path d="M19 5.5v13a1 1 0 0 1-1.5.8L8 12.8a1 1 0 0 1 0-1.6l9.5-6.5a1 1 0 0 1 1.5.8z"/><rect x="4.5" y="5" width="2.5" height="14" rx="1"/>'),
  shuffle: P('<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>'),
  repeat: P('<path d="m17 1 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>'),
  repeatOne: P('<path d="m17 1 4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/><path d="M11 10h1v5"/>'),
  heart: P('<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>'),
  heartFill: F('<path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8z"/>'),
  more: F('<circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/>'),
  plus: P('<path d="M12 5v14M5 12h14"/>'),
  import: P('<path d="M12 3v12M7 10l5 5 5-5"/><path d="M5 21h14"/>'),
  down: P('<path d="m6 9 6 6 6-6"/>'),
  back: P('<path d="m15 18-6-6 6-6"/>'),
  sort: P('<path d="M7 4v16M3 16l4 4 4-4M14 6h7M14 12h5M14 18h3"/>'),
  backup: P('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>'),
  trash: P('<path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15"/>'),
  volume: P('<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'),
  offline: P('<path d="m2 2 20 20M8.5 16.5a5 5 0 0 1 7 0M2 8.8a15 15 0 0 1 4.2-2.7M10.7 5.1A15 15 0 0 1 22 8.8M5 12.5a10 10 0 0 1 5.2-2.8M18.9 12.5a10 10 0 0 0-2.2-1.6M12 20h.01"/>'),
  up: P('<path d="m18 15-6-6-6 6"/>'),
  music: P('<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>')
}

export function icon(name, cls = '') { return h('span', { class: 'icon ' + cls, html: icons[name] }) }

let toastTimer
export function toast(msg, kind = '') {
  let el = document.getElementById('toast')
  if (!el) { el = h('div', { id: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(el) }
  el.textContent = msg
  el.className = 'show ' + kind
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { el.className = '' }, 3200)
}

/** Bottom action sheet. items: [{label, danger, run}] */
export function sheet(title, items) {
  const close = () => { wrap.classList.remove('open'); setTimeout(() => wrap.remove(), 200) }
  const wrap = h('div', { class: 'sheet-wrap', onclick: e => { if (e.target === wrap) close() } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': title },
      title && h('div', { class: 'sheet-title' }, title),
      items.map(it => h('button', { class: 'sheet-item' + (it.danger ? ' danger' : ''), onclick: () => { close(); it.run() } }, it.label)),
      h('button', { class: 'sheet-item cancel', onclick: close }, 'キャンセル')))
  document.body.append(wrap)
  requestAnimationFrame(() => wrap.classList.add('open'))
}

export function confirmBox(message) { return Promise.resolve(window.confirm(message)) }
export function promptBox(message, value = '') { return Promise.resolve(window.prompt(message, value)) }

export function bytes(n) {
  if (!Number.isFinite(n)) return '-'
  const u = ['B', 'KB', 'MB', 'GB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return (i ? n.toFixed(n < 10 ? 1 : 0) : n) + ' ' + u[i]
}
