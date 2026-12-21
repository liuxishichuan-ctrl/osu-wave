// Backup / restore. A backup is a stored ZIP:
//   backup.json                — metadata (tracks, favorites, playlists, settings, history)
//   audio/<sha256>.<ext>       — audio (optional)
//   covers/<sha256>            — artwork (optional)
// Large libraries can be split into several parts; every part carries the
// full metadata, and restore accepts the parts in any order.
import { createZip, readZip, extract, ZipError } from './zip.js'
import { validTrack } from './db.js'
import { sha256 } from './importer.js'

export const BACKUP_FORMAT = 'osuwave-web-backup'
export const BACKUP_VERSION = 1

const EXT = { 'audio/mpeg': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac', 'audio/aiff': 'aiff' }

export async function collectMeta(store) {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    app: 'osu!wave Custom Web Edition',
    tracks: await store.tracks(),
    favorites: [...await store.favorites()],
    playlists: await store.playlists(),
    settings: await store.settings(),
    history: (await store.history(1000)).map(({ id, at }) => ({ id, at }))
  }
}

/**
 * @returns {Promise<Blob[]>} one or more ZIP parts
 */
export async function createBackup(store, { includeAudio = true, partBytes = 900 * 1024 * 1024, onProgress } = {}) {
  const meta = await collectMeta(store)
  const enc = new TextEncoder()
  const parts = []
  let files = [], bytes = 0, index = 0
  const flush = () => {
    const json = enc.encode(JSON.stringify({ ...meta, part: ++index }))
    parts.push(new Blob(createZip([{ name: 'backup.json', data: json }, ...files]), { type: 'application/zip' }))
    files = []; bytes = 0
  }
  if (includeAudio) {
    let n = 0
    for (const t of meta.tracks) {
      onProgress?.(++n, meta.tracks.length)
      const a = await store.audio(t.id)
      if (!a) continue
      const size = a.data.byteLength
      if (bytes && bytes + size > partBytes) flush()
      files.push({ name: `audio/${t.id}.${EXT[a.type] || 'bin'}`, data: new Uint8Array(a.data) })
      bytes += size
      const c = await store.cover(t.id)
      if (c) { files.push({ name: `covers/${t.id}`, data: new Uint8Array(c.data), type: c.type }); bytes += c.data.byteLength }
    }
  }
  flush()
  // Record cover MIME types in metadata (covers/<id> has no extension).
  return parts
}

const s = (v, n = 500) => typeof v === 'string' ? v.slice(0, n) : ''
function sanitizeTrack(t) {
  if (!validTrack(t)) return null
  const num = v => (Number.isFinite(v) ? v : undefined)
  return {
    id: t.id, title: s(t.title), titleUnicode: s(t.titleUnicode), artist: s(t.artist), artistUnicode: s(t.artistUnicode),
    creator: s(t.creator), source: s(t.source), tags: s(t.tags, 300), setId: num(t.setId), bpm: num(t.bpm),
    bpmMin: num(t.bpmMin), bpmMax: num(t.bpmMax), previewTime: num(t.previewTime), duration: num(t.duration),
    charts: Array.isArray(t.charts) ? t.charts.slice(0, 300).map(c => ({ version: s(c?.version, 200), mode: num(c?.mode) ?? 0, mapId: num(c?.mapId), bpm: num(c?.bpm) })) : [],
    audioName: s(t.audioName), audioType: s(t.audioType, 40), audioSize: num(t.audioSize), hasCover: !!t.hasCover,
    addedAt: num(t.addedAt) ?? Date.now(), fileName: s(t.fileName), playCount: num(t.playCount), lastPlayed: num(t.lastPlayed)
  }
}

const SAFE_SETTINGS = new Set(['rate', 'preservePitch', 'volume', 'webAudioVolume', 'repeat', 'shuffle', 'sort', 'pitchPreset'])

/**
 * Restore one or more backup files.
 * mode 'merge' keeps existing data, 'replace' wipes everything first.
 */
export async function restoreBackup(store, buffers, { mode = 'merge', onProgress } = {}) {
  const report = { tracks: 0, skipped: 0, missingAudio: 0, playlists: 0, favorites: 0, errors: [] }
  const opened = []
  let meta = null
  for (const buf of buffers) {
    const zip = readZip(buf)
    const entry = zip.entries.find(e => e.name === 'backup.json')
    if (!entry) throw new ZipError('not-backup', 'バックアップファイルではありません（backup.json がありません）')
    let m
    try { m = JSON.parse(new TextDecoder().decode(extract(zip, entry, 64 * 1024 * 1024))) } catch { throw new ZipError('corrupt', 'backup.json を読み取れません') }
    if (m?.format !== BACKUP_FORMAT) throw new ZipError('not-backup', 'このアプリのバックアップではありません')
    if (!(m.version <= BACKUP_VERSION)) throw new ZipError('version', 'より新しいバージョンのバックアップです。アプリを更新してください')
    opened.push(zip)
    if (!meta || m.createdAt > meta.createdAt) meta = m
  }
  if (!meta) throw new ZipError('not-backup', 'ファイルがありません')
  if (mode === 'replace') await store.clearAll()

  // Locate audio/cover entries across all parts.
  const audioAt = new Map(), coverAt = new Map()
  for (const zip of opened) for (const e of zip.entries) {
    const a = e.name.match(/^audio\/([a-f0-9]{64})\.\w+$/); if (a) audioAt.set(a[1], [zip, e])
    const c = e.name.match(/^covers\/([a-f0-9]{64})$/); if (c) coverAt.set(c[1], [zip, e])
  }
  const tracks = (Array.isArray(meta.tracks) ? meta.tracks : []).map(sanitizeTrack).filter(Boolean)
  let n = 0
  const restored = new Set()
  for (const t of tracks) {
    onProgress?.(++n, tracks.length)
    if (await store.hasTrack(t.id)) { report.skipped++; restored.add(t.id); continue }
    const loc = audioAt.get(t.id)
    if (!loc) { report.missingAudio++; continue }
    try {
      const bytes = extract(loc[0], loc[1], 512 * 1024 * 1024)
      if (await sha256(bytes) !== t.id) { report.errors.push(`${t.title}: 音声データが一致しません（破損）`); continue }
      let cover = null
      const cl = coverAt.get(t.id)
      if (cl) {
        try {
          const cb = extract(cl[0], cl[1], 32 * 1024 * 1024)
          const type = cb[0] === 0x89 ? 'image/png' : cb[0] === 0xff ? 'image/jpeg' : 'image/webp'
          cover = { data: cb.buffer.slice(cb.byteOffset, cb.byteOffset + cb.byteLength), type }
        } catch { /* artwork is optional */ }
      }
      await store.addTrack({ ...t, hasCover: !!cover }, { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), type: t.audioType || 'audio/mpeg' }, cover)
      report.tracks++
      restored.add(t.id)
    } catch (e) {
      if (e?.code === 'quota') throw e
      report.errors.push(`${t.title}: ${e.message}`)
    }
  }
  const known = new Set((await store.tracks()).map(t => t.id))
  const favs = await store.favorites()
  for (const id of Array.isArray(meta.favorites) ? meta.favorites : []) {
    if (typeof id === 'string' && known.has(id) && !favs.has(id)) { await store.setFavorite(id, true); report.favorites++ }
  }
  const existing = new Map((await store.playlists()).map(p => [p.id, p]))
  for (const p of Array.isArray(meta.playlists) ? meta.playlists : []) {
    if (!p || typeof p.id !== 'string' || typeof p.name !== 'string') continue
    const items = (Array.isArray(p.items) ? p.items : []).filter(id => known.has(id))
    const cur = existing.get(p.id)
    await store.savePlaylist({ id: p.id, name: s(p.name, 100), createdAt: Number(p.createdAt) || Date.now(), items: cur ? [...cur.items, ...items] : items })
    report.playlists++
  }
  if (meta.settings && typeof meta.settings === 'object') {
    for (const [k, v] of Object.entries(meta.settings)) if (SAFE_SETTINGS.has(k)) await store.setSetting(k, v)
  }
  return report
}
