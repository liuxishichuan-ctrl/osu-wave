// .osz import. Mirrors the rules of the iOS importer (Catalog.swift):
// size limits per entry, CRC check, SHA-256 of the audio as identity,
// background image as cover, Unicode title preferred for display.
import { readZip, extract, ZipError } from './zip.js'
import { parseOsu } from './osu.js'

export const IMPORT_LIMITS = {
  osz: 600 * 1024 * 1024,
  osu: 8 * 1024 * 1024,
  audio: 200 * 1024 * 1024,
  image: 16 * 1024 * 1024,
  maxCharts: 300
}

const AUDIO_TYPES = {
  mp3: 'audio/mpeg', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav',
  m4a: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', aif: 'audio/aiff', aiff: 'audio/aiff'
}
const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }

export const ext = name => (name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase()
export const audioType = name => AUDIO_TYPES[ext(name)]

export async function sha256(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('')
}

const dirOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '')

function sniffAudio(bytes) {
  const s = String.fromCharCode(...bytes.subarray(0, 12))
  if (s.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) return 'audio/mpeg'
  if (s.startsWith('OggS')) return 'audio/ogg'
  if (s.startsWith('RIFF') && s.slice(8, 12) === 'WAVE') return 'audio/wav'
  if (s.startsWith('fLaC')) return 'audio/flac'
  if (s.slice(4, 8) === 'ftyp') return 'audio/mp4'
  return null
}

function sniffImage(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg'
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png'
  if (String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp'
  if (String.fromCharCode(...bytes.subarray(0, 3)) === 'GIF') return 'image/gif'
  return null
}

/**
 * Import one .osz.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @param {{store: import('./db.js').Store, thumbnail?: (bytes:Uint8Array,type:string)=>Promise<{data:ArrayBuffer,type:string}|null>, fileName?: string}} opts
 * @returns {Promise<{added: object[], duplicates: object[], errors: string[]}>}
 */
export async function importOsz(buffer, { store, thumbnail, fileName = '' } = {}) {
  const result = { added: [], duplicates: [], errors: [] }
  const size = buffer.byteLength
  if (size > IMPORT_LIMITS.osz) throw new ZipError('too-large', `${fileName} が大きすぎます（上限 ${IMPORT_LIMITS.osz >> 20}MB）`)
  const zip = readZip(buffer)
  const byName = new Map()
  for (const e of zip.entries) byName.set(e.name.toLowerCase(), e)
  const charts = zip.entries.filter(e => /\.osu$/i.test(e.name)).slice(0, IMPORT_LIMITS.maxCharts)
  if (!charts.length) throw new ZipError('no-charts', `${fileName} に譜面(.osu)が含まれていません`)

  // Group difficulties by audio file: one playable track per audio.
  const groups = new Map()
  const dec = new TextDecoder('utf-8')
  for (const entry of charts) {
    let meta
    try { meta = parseOsu(dec.decode(extract(zip, entry, IMPORT_LIMITS.osu))) } catch (e) {
      result.errors.push(`${entry.name}: ${e.message}`); continue
    }
    if (!meta) { result.errors.push(`${entry.name}: 譜面として読み取れません`); continue }
    let path = (dirOf(entry.name) + meta.audio).toLowerCase()
    let audioEntry = byName.get(path)
    if (!audioEntry) {
      // Filename encodings differ between tools; fall back to the only audio in the folder.
      const candidates = zip.entries.filter(e => dirOf(e.name) === dirOf(entry.name) && audioType(e.name))
      if (candidates.length === 1) { audioEntry = candidates[0]; path = audioEntry.name.toLowerCase() }
    }
    if (!audioEntry) { result.errors.push(`${meta.title || entry.name}: 音声ファイル ${meta.audio} が見つかりません`); continue }
    if (!audioType(audioEntry.name)) { result.errors.push(`${meta.audio}: 未対応の音声形式です`); continue }
    const g = groups.get(path) || { audioEntry, dir: dirOf(entry.name), charts: [] }
    g.charts.push(meta)
    groups.set(path, g)
  }

  for (const g of groups.values()) {
    try {
      const audioBytes = extract(zip, g.audioEntry, IMPORT_LIMITS.audio)
      const type = sniffAudio(audioBytes) || audioType(g.audioEntry.name)
      if (!sniffAudio(audioBytes)) result.errors.push(`${g.audioEntry.name}: 音声形式を判別できません（再生できない可能性）`)
      const id = await sha256(audioBytes)
      const first = g.charts[0]
      const summary = { id, title: first.titleUnicode || first.title, artist: first.artistUnicode || first.artist }
      if (await store.hasTrack(id)) { result.duplicates.push(summary); continue }

      let cover = null
      const bgName = g.charts.map(c => c.background).find(Boolean)
      const bg = bgName && zip.entries.find(e => e.name.toLowerCase() === (g.dir + bgName).toLowerCase())
      if (bg && IMAGE_TYPES[ext(bg.name)]) {
        try {
          const img = extract(zip, bg, IMPORT_LIMITS.image)
          const itype = sniffImage(img)
          if (itype) cover = (thumbnail && await thumbnail(img, itype)) || { data: img.buffer.slice(img.byteOffset, img.byteOffset + img.byteLength), type: itype }
        } catch { /* a broken background must never reject a playable track */ }
      }

      const bpms = g.charts.map(c => c.bpm).filter(Boolean)
      const track = {
        id,
        title: first.title,
        titleUnicode: first.titleUnicode,
        artist: first.artist,
        artistUnicode: first.artistUnicode,
        creator: first.creator,
        source: first.source,
        tags: first.tags.slice(0, 300),
        setId: g.charts.map(c => c.setId).find(Boolean),
        bpm: first.bpm,
        bpmMin: Math.min(...g.charts.map(c => c.bpmMin || c.bpm).filter(Boolean)) || undefined,
        bpmMax: Math.max(...g.charts.map(c => c.bpmMax || c.bpm).filter(Boolean)) || undefined,
        previewTime: first.previewTime,
        charts: g.charts.map(c => ({ version: c.version, mode: c.mode, mapId: c.mapId, bpm: c.bpm })),
        audioName: g.audioEntry.name.split('/').pop(),
        audioType: type,
        audioSize: audioBytes.length,
        hasCover: !!cover,
        addedAt: Date.now(),
        fileName
      }
      if (!bpms.length) { delete track.bpmMin; delete track.bpmMax }
      if (track.bpmMin === track.bpmMax) { delete track.bpmMin; delete track.bpmMax }
      await store.addTrack(track, { data: audioBytes.buffer.slice(audioBytes.byteOffset, audioBytes.byteOffset + audioBytes.byteLength), type }, cover)
      result.added.push(summary)
    } catch (e) {
      if (e?.code === 'quota') throw e
      result.errors.push(`${g.audioEntry.name}: ${e.message}`)
    }
  }
  return result
}
