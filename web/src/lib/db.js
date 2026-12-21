// IndexedDB storage with versioned migrations.
// Audio and artwork are stored as ArrayBuffer + MIME type, which is the most
// reliable representation across Safari versions.

export const DB_NAME = 'osuwave-web'
export const DB_VERSION = 1

// Each entry upgrades from (index) to (index + 1). Never edit a released step;
// append a new one and bump DB_VERSION.
export const MIGRATIONS = [
  (db) => {
    const tracks = db.createObjectStore('tracks', { keyPath: 'id' })
    tracks.createIndex('addedAt', 'addedAt')
    tracks.createIndex('setId', 'setId')
    db.createObjectStore('audio', { keyPath: 'id' })
    db.createObjectStore('covers', { keyPath: 'id' })
    db.createObjectStore('favorites', { keyPath: 'id' })
    db.createObjectStore('playlists', { keyPath: 'id' })
    const history = db.createObjectStore('history', { keyPath: 'seq', autoIncrement: true })
    history.createIndex('at', 'at')
    db.createObjectStore('kv', { keyPath: 'key' })
  }
]

const req = r => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result)
  r.onerror = () => reject(r.error)
})
const done = tx => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve()
  tx.onerror = () => reject(tx.error)
  tx.onabort = () => reject(tx.error || new Error('トランザクションが中断されました'))
})

export class DBError extends Error {
  constructor(code, message, cause) { super(message); this.code = code; this.cause = cause }
}

export async function openDB(factory = globalThis.indexedDB, name = DB_NAME) {
  if (!factory) throw new DBError('unsupported', 'このブラウザはIndexedDBに対応していません（プライベートブラウズでは使えない場合があります）')
  const open = factory.open(name, DB_VERSION)
  open.onupgradeneeded = (e) => {
    const db = open.result
    for (let v = e.oldVersion; v < DB_VERSION; v++) MIGRATIONS[v](db, open.transaction)
  }
  const blocked = new Promise((_, reject) => {
    open.onblocked = () => reject(new DBError('blocked', '他のタブでアプリが開いています。閉じてから再読み込みしてください'))
  })
  let db
  try {
    db = await Promise.race([req(open), blocked])
  } catch (e) {
    if (e instanceof DBError) throw e
    if (e?.name === 'VersionError') throw new DBError('version', 'データベースのバージョンがこのアプリより新しいです。アプリを更新してください', e)
    throw new DBError('open', 'データベースを開けません: ' + (e?.message || e), e)
  }
  db.onversionchange = () => { db.close() }
  return new Store(db, factory, name)
}

const TRACK_FIELDS = ['id', 'title', 'artist', 'addedAt']

export function validTrack(t) {
  return !!t && typeof t === 'object' && TRACK_FIELDS.every(k => k in t) &&
    typeof t.id === 'string' && /^[a-f0-9]{64}$/.test(t.id)
}

export class Store {
  constructor(db, factory, name) { this.db = db; this.factory = factory; this.name = name }

  close() { this.db.close() }

  tx(stores, mode = 'readonly') { return this.db.transaction(stores, mode) }

  async get(store, key) { return req(this.tx(store).objectStore(store).get(key)) }
  async getAll(store) { return req(this.tx(store).objectStore(store).getAll()) }
  async keys(store) { return req(this.tx(store).objectStore(store).getAllKeys()) }
  async put(store, value) { const t = this.tx(store, 'readwrite'); t.objectStore(store).put(value); return done(t) }
  async delete(store, key) { const t = this.tx(store, 'readwrite'); t.objectStore(store).delete(key); return done(t) }
  async count(store) { return req(this.tx(store).objectStore(store).count()) }

  async hasTrack(id) { return (await req(this.tx('tracks').objectStore('tracks').count(id))) > 0 }

  /** Atomically save a track with its audio and optional cover. */
  async addTrack(track, audio, cover) {
    if (!validTrack(track)) throw new DBError('invalid', '曲データが不正です')
    const t = this.tx(['tracks', 'audio', 'covers'], 'readwrite')
    t.objectStore('audio').put({ id: track.id, data: audio.data, type: audio.type })
    if (cover) t.objectStore('covers').put({ id: track.id, data: cover.data, type: cover.type })
    t.objectStore('tracks').put(track)
    try { await done(t) } catch (e) {
      if (e?.name === 'QuotaExceededError') throw new DBError('quota', '保存容量が不足しています。不要な曲を削除するか、バックアップ後に整理してください', e)
      throw new DBError('write', '保存に失敗しました: ' + (e?.message || e), e)
    }
  }

  async updateTrack(id, patch) {
    const t = this.tx('tracks', 'readwrite')
    const s = t.objectStore('tracks')
    const cur = await req(s.get(id))
    if (cur) s.put({ ...cur, ...patch, id })
    return done(t)
  }

  async removeTrack(id) {
    const t = this.tx(['tracks', 'audio', 'covers', 'favorites', 'playlists'], 'readwrite')
    for (const s of ['tracks', 'audio', 'covers', 'favorites']) t.objectStore(s).delete(id)
    const pl = t.objectStore('playlists')
    const all = await req(pl.getAll())
    for (const p of all) if (p.items?.includes(id)) pl.put({ ...p, items: p.items.filter(x => x !== id) })
    return done(t)
  }

  /** Tracks, skipping records that fail validation (corruption guard). */
  async tracks() {
    const all = await this.getAll('tracks')
    const ok = all.filter(validTrack)
    this.lastInvalid = all.length - ok.length
    return ok
  }

  async audio(id) { return this.get('audio', id) }
  async cover(id) { return this.get('covers', id) }

  async favorites() { return new Set((await this.getAll('favorites')).map(f => f.id)) }
  async setFavorite(id, on) {
    if (on) await this.put('favorites', { id, at: Date.now() })
    else await this.delete('favorites', id)
  }

  async playlists() { return (await this.getAll('playlists')).sort((a, b) => a.createdAt - b.createdAt) }
  async savePlaylist(p) {
    if (!p?.id || typeof p.name !== 'string') throw new DBError('invalid', 'プレイリストが不正です')
    await this.put('playlists', { ...p, items: [...new Set(p.items || [])], updatedAt: Date.now() })
  }

  async addHistory(id) {
    const t = this.tx('history', 'readwrite')
    const s = t.objectStore('history')
    s.add({ id, at: Date.now() })
    // Keep the last 1000 plays.
    const n = await req(s.count())
    if (n > 1000) {
      const cur = s.openCursor()
      let left = n - 1000
      cur.onsuccess = () => { const c = cur.result; if (c && left-- > 0) { c.delete(); c.continue() } }
    }
    return done(t)
  }
  async history(limit = 200) {
    const out = []
    const t = this.tx('history')
    const cur = t.objectStore('history').openCursor(null, 'prev')
    await new Promise((resolve, reject) => {
      cur.onsuccess = () => {
        const c = cur.result
        if (!c || out.length >= limit) return resolve()
        out.push(c.value); c.continue()
      }
      cur.onerror = () => reject(cur.error)
    })
    return out
  }
  async clearHistory() { const t = this.tx('history', 'readwrite'); t.objectStore('history').clear(); return done(t) }

  async setting(key, fallback) { const r = await this.get('kv', key); return r ? r.value : fallback }
  async setSetting(key, value) { return this.put('kv', { key, value }) }
  async settings() { return Object.fromEntries((await this.getAll('kv')).map(r => [r.key, r.value])) }

  /** Check references between stores; optionally delete orphans. */
  async integrity(repair = false) {
    const [tracks, audioKeys, coverKeys] = await Promise.all([this.getAll('tracks'), this.keys('audio'), this.keys('covers')])
    const ids = new Set(tracks.filter(validTrack).map(t => t.id))
    const audioSet = new Set(audioKeys)
    const report = {
      invalidTracks: tracks.filter(t => !validTrack(t)).map(t => t?.id),
      missingAudio: [...ids].filter(id => !audioSet.has(id)),
      orphanAudio: audioKeys.filter(k => !ids.has(k)),
      orphanCovers: coverKeys.filter(k => !ids.has(k))
    }
    if (repair) {
      const t = this.tx(['tracks', 'audio', 'covers'], 'readwrite')
      for (const k of report.invalidTracks) if (k !== undefined) t.objectStore('tracks').delete(k)
      for (const k of report.missingAudio) { t.objectStore('tracks').delete(k); t.objectStore('covers').delete(k) }
      for (const k of report.orphanAudio) t.objectStore('audio').delete(k)
      for (const k of report.orphanCovers) t.objectStore('covers').delete(k)
      await done(t)
    }
    return report
  }

  async clearAll() {
    const names = [...this.db.objectStoreNames]
    const t = this.tx(names, 'readwrite')
    for (const n of names) t.objectStore(n).clear()
    return done(t)
  }
}

export async function deleteDatabase(factory = globalThis.indexedDB, name = DB_NAME) {
  return req(factory.deleteDatabase(name))
}
