// Pure play-queue logic (no DOM) so it can be unit tested.

export const REPEAT = ['off', 'all', 'one']

export function shuffled(ids, keepFirst, random = Math.random) {
  const a = ids.filter(id => id !== keepFirst)
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]]
  }
  return keepFirst != null && ids.includes(keepFirst) ? [keepFirst, ...a] : a
}

export class Queue {
  constructor({ ids = [], index = 0, shuffle = false, repeat = 'off', random = Math.random } = {}) {
    this.random = random
    this.source = [...ids]
    this.repeat = REPEAT.includes(repeat) ? repeat : 'off'
    this.shuffle = false
    this.order = [...ids]
    this.index = Math.min(Math.max(0, index), Math.max(0, ids.length - 1))
    if (shuffle) this.setShuffle(true)
  }

  get current() { return this.order[this.index] }
  get length() { return this.order.length }

  set(ids, startId) {
    this.source = [...ids]
    this.order = this.shuffle ? shuffled(ids, startId, this.random) : [...ids]
    this.index = Math.max(0, this.order.indexOf(startId))
  }

  setShuffle(on) {
    const cur = this.current
    this.shuffle = on
    this.order = on ? shuffled(this.source, cur, this.random) : [...this.source]
    this.index = Math.max(0, this.order.indexOf(cur))
  }

  cycleRepeat() {
    this.repeat = REPEAT[(REPEAT.indexOf(this.repeat) + 1) % REPEAT.length]
    return this.repeat
  }

  /** Track to play after the current one ends naturally. null = stop. */
  afterEnded() {
    if (!this.length) return null
    if (this.repeat === 'one') return this.current
    return this.next(false)
  }

  /** Move forward. `user` skips ignore repeat-one and wrap around. */
  next(user = true) {
    if (!this.length) return null
    if (this.index + 1 < this.length) { this.index++; return this.current }
    if (this.repeat === 'all' || user) {
      if (this.shuffle) this.order = shuffled(this.source, null, this.random)
      this.index = 0
      return this.current
    }
    return null
  }

  prev() {
    if (!this.length) return null
    this.index = this.index > 0 ? this.index - 1 : this.length - 1
    return this.current
  }

  remove(id) {
    const cur = this.current
    this.source = this.source.filter(x => x !== id)
    this.order = this.order.filter(x => x !== id)
    const i = this.order.indexOf(cur)
    this.index = i >= 0 ? i : Math.min(this.index, Math.max(0, this.length - 1))
  }

  toJSON() { return { ids: this.source, order: this.order, index: this.index, shuffle: this.shuffle, repeat: this.repeat } }

  static from(json, random) {
    const q = new Queue({ ids: json?.ids || [], repeat: json?.repeat, random })
    if (Array.isArray(json?.order) && json.order.length === q.source.length) {
      q.order = [...json.order]; q.shuffle = !!json.shuffle
    }
    q.index = Math.min(Math.max(0, json?.index | 0), Math.max(0, q.length - 1))
    return q
  }
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00'
  sec = Math.floor(sec)
  const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0')
}

export function sortTracks(tracks, key, favorites = new Set()) {
  const name = t => (t.titleUnicode || t.title || '').toLocaleLowerCase('ja')
  const artist = t => (t.artistUnicode || t.artist || '').toLocaleLowerCase('ja')
  const cmp = {
    added: (a, b) => b.addedAt - a.addedAt,
    title: (a, b) => name(a).localeCompare(name(b), 'ja'),
    artist: (a, b) => artist(a).localeCompare(artist(b), 'ja') || name(a).localeCompare(name(b), 'ja'),
    bpm: (a, b) => (b.bpm || 0) - (a.bpm || 0),
    duration: (a, b) => (b.duration || 0) - (a.duration || 0),
    plays: (a, b) => (b.playCount || 0) - (a.playCount || 0) || (b.lastPlayed || 0) - (a.lastPlayed || 0),
    favorite: (a, b) => (favorites.has(b.id) - favorites.has(a.id)) || b.addedAt - a.addedAt
  }[key] || ((a, b) => b.addedAt - a.addedAt)
  return [...tracks].sort(cmp)
}

/** Normalise text for search: case, width (全角/半角), kana (カタカナ→ひらがな). */
export function fold(s) {
  return String(s || '').normalize('NFKC').toLocaleLowerCase('ja')
    .replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
}

export function searchTracks(tracks, query) {
  const terms = fold(query).split(/\s+/).filter(Boolean)
  if (!terms.length) return tracks
  return tracks.filter(t => {
    const hay = fold([t.title, t.titleUnicode, t.artist, t.artistUnicode, t.creator, t.source, t.tags, ...(t.charts || []).map(c => c.version)].join(' '))
    return terms.every(term => hay.includes(term))
  })
}
