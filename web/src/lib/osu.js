// .osu metadata parser. Ported from the desktop scanner (src/scan.cjs,
// src/rates.cjs) and the iOS importer (mobile/ios/Sources/Catalog.swift).

const WANTED = new Set([
  'AudioFilename', 'PreviewTime', 'Mode',
  'Title', 'TitleUnicode', 'Artist', 'ArtistUnicode', 'Creator', 'Version',
  'Source', 'Tags', 'BeatmapID', 'BeatmapSetID'
])

function clean(value) {
  // Strip control characters; keep it short so a hostile file can't bloat the DB.
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 500)
}

/** Parse an .osu text. Returns null when it does not look like a beatmap. */
export function parseOsu(text) {
  if (typeof text !== 'string') return null
  text = text.replace(/^\uFEFF/, '')
  if (!/osu file format v\d+/i.test(text.slice(0, 200))) return null
  const fields = {}
  let section = ''
  let background = null
  const bpms = []
  let hitObjects = 0
  let lastHit = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('//')) continue
    if (line.startsWith('[') && line.endsWith(']')) { section = line; continue }
    if (line.length > 4096) continue
    if (section === '[General]' || section === '[Metadata]') {
      const colon = line.indexOf(':')
      if (colon < 0) continue
      const key = line.slice(0, colon).trim()
      if (WANTED.has(key)) fields[key] = clean(line.slice(colon + 1))
    } else if (section === '[Events]' && background === null) {
      // 0,0,"bg.jpg",0,0  or  Background,0,"bg.jpg"
      const m = line.match(/^(?:0|Background)\s*,\s*0\s*,\s*"([^"]+)"/i) || line.match(/^(?:0|Background)\s*,\s*0\s*,\s*([^,"]+)/i)
      if (m) background = clean(m[1])
    } else if (section === '[TimingPoints]') {
      const p = line.split(',')
      const length = Number(p[1])
      const uninherited = p.length < 7 ? true : Number(p[6]) !== 0
      if (uninherited && length > 0 && Number.isFinite(Number(p[0]))) {
        const bpm = 60000 / length
        if (bpm >= 1 && bpm <= 5000) bpms.push(Math.round(bpm * 100) / 100)
      }
    } else if (section === '[HitObjects]') {
      const t = Number(line.split(',', 3)[2])
      if (Number.isFinite(t)) { hitObjects++; if (t > lastHit) lastHit = t }
    }
  }
  const audio = (fields.AudioFilename || '').replace(/^"|"$/g, '')
  if (!audio) return null
  const num = k => { const n = Number(fields[k]); return Number.isFinite(n) && n > 0 ? n : undefined }
  const mode = Number(fields.Mode)
  return {
    audio,
    background,
    title: fields.Title || fields.TitleUnicode || '',
    titleUnicode: fields.TitleUnicode || '',
    artist: fields.Artist || fields.ArtistUnicode || '',
    artistUnicode: fields.ArtistUnicode || '',
    creator: fields.Creator || '',
    version: fields.Version || '',
    source: fields.Source || '',
    tags: fields.Tags || '',
    setId: num('BeatmapSetID'),
    mapId: num('BeatmapID'),
    mode: [0, 1, 2, 3].includes(mode) ? mode : 0,
    previewTime: Number(fields.PreviewTime) > 0 ? Number(fields.PreviewTime) : undefined,
    ...tempo(bpms),
    hitObjects,
    drainMs: lastHit || undefined
  }
}

/** Same rule as src/rates.cjs tempo(): first red line is the main BPM. */
export function tempo(points) {
  if (!points.length) return {}
  const bpm = points[0]
  let low = bpm, high = bpm
  for (const n of points) { low = Math.min(low, n); high = Math.max(high, n) }
  return low === high ? { bpm } : { bpm, bpmMin: low, bpmMax: high }
}

export const MODES = ['osu!', 'taiko', 'catch', 'mania']
