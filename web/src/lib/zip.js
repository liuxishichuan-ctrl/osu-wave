// Minimal, defensive ZIP reader/writer for .osz import and backups.
// Reads the central directory itself so every entry's declared size, CRC and
// compression method can be checked before any data is inflated.
import { Inflate } from 'fflate'

export class ZipError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

export function crc32(bytes, crc = 0) {
  crc = ~crc >>> 0
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return ~crc >>> 0
}

const utf8 = new TextDecoder('utf-8', { fatal: true })
const utf8Loose = new TextDecoder('utf-8')
let sjis = null
try { sjis = new TextDecoder('shift_jis') } catch { /* not available */ }

function decodeName(bytes, isUtf8) {
  if (isUtf8) return utf8Loose.decode(bytes)
  // Pure ASCII is identical in every code page.
  if (bytes.every(b => b < 0x80)) return utf8Loose.decode(bytes)
  try { return utf8.decode(bytes) } catch { /* not UTF-8 */ }
  // Many Japanese archives store names in Shift_JIS without the UTF-8 flag.
  return sjis ? sjis.decode(bytes) : utf8Loose.decode(bytes)
}

export const LIMITS = {
  maxEntries: 20000,
  maxArchiveBytes: 1024 * 1024 * 1024
}

/** Parse the central directory. Throws ZipError for anything that is not a sane ZIP. */
export function readZip(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  if (bytes.length < 22) throw new ZipError('not-zip', 'ZIPファイルではありません')
  if (bytes.length > LIMITS.maxArchiveBytes) throw new ZipError('too-large', 'ファイルが大きすぎます')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(0, true) !== 0x04034b50 && view.getUint32(0, true) !== 0x06054b50)
    throw new ZipError('not-zip', 'ZIPファイルではありません')
  let eocd = -1
  const stop = Math.max(0, bytes.length - 22 - 0xffff)
  for (let i = bytes.length - 22; i >= stop; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new ZipError('corrupt', 'ZIPの終端情報が見つかりません（破損している可能性）')
  const count = view.getUint16(eocd + 10, true)
  const cdSize = view.getUint32(eocd + 12, true)
  const cdOffset = view.getUint32(eocd + 16, true)
  if (count === 0xffff || cdOffset === 0xffffffff) throw new ZipError('zip64', 'ZIP64形式には対応していません')
  if (count > LIMITS.maxEntries) throw new ZipError('too-many', 'ZIP内のファイル数が多すぎます')
  if (cdOffset + cdSize > eocd) throw new ZipError('corrupt', 'ZIPの目次が壊れています')
  const entries = []
  let p = cdOffset
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50)
      throw new ZipError('corrupt', 'ZIPの目次が壊れています')
    const flags = view.getUint16(p + 8, true)
    const method = view.getUint16(p + 10, true)
    const crc = view.getUint32(p + 16, true)
    const csize = view.getUint32(p + 20, true)
    const usize = view.getUint32(p + 24, true)
    const nameLen = view.getUint16(p + 28, true)
    const extraLen = view.getUint16(p + 30, true)
    const commentLen = view.getUint16(p + 32, true)
    const local = view.getUint32(p + 42, true)
    if (p + 46 + nameLen > bytes.length) throw new ZipError('corrupt', 'ZIPの目次が壊れています')
    const name = decodeName(bytes.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0)
    p += 46 + nameLen + extraLen + commentLen
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff)
      throw new ZipError('zip64', 'ZIP64形式には対応していません')
    if (name.endsWith('/')) continue
    entries.push({ name: normalize(name), rawName: name, flags, method, crc, csize, usize, local })
  }
  return { bytes, view, entries }
}

/** Normalise a path inside the archive; reject traversal. Only used as a lookup key. */
export function normalize(name) {
  const parts = []
  for (const part of name.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue
    if (part === '..') { parts.pop(); continue }
    parts.push(part)
  }
  return parts.join('/')
}

/** Extract one entry with a hard output limit, CRC and size verification. */
export function extract(zip, entry, limit) {
  if (entry.flags & 1) throw new ZipError('encrypted', '暗号化されたZIPには対応していません')
  if (entry.usize > limit) throw new ZipError('oversized', `${entry.name} が大きすぎます`)
  const { view, bytes } = zip
  const at = entry.local
  if (at + 30 > bytes.length || view.getUint32(at, true) !== 0x04034b50)
    throw new ZipError('corrupt', `${entry.name} のヘッダーが壊れています`)
  const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true)
  const end = start + entry.csize
  if (end > bytes.length) throw new ZipError('corrupt', `${entry.name} のデータが途中で切れています`)
  const raw = bytes.subarray(start, end)
  let out
  if (entry.method === 0) {
    out = raw.slice()
  } else if (entry.method === 8) {
    // Stream inflate so a lying size header cannot exhaust memory (zip bomb).
    const max = Math.min(limit, entry.usize)
    out = new Uint8Array(entry.usize)
    let written = 0
    const inf = new Inflate((chunk) => {
      if (written + chunk.length > max) throw new ZipError('oversized', `${entry.name} の展開サイズが不正です`)
      out.set(chunk, written)
      written += chunk.length
    })
    try {
      inf.push(raw, true)
    } catch (e) {
      if (e instanceof ZipError) throw e
      throw new ZipError('corrupt', `${entry.name} を展開できません`)
    }
    if (written !== entry.usize) throw new ZipError('corrupt', `${entry.name} のサイズが一致しません`)
  } else {
    throw new ZipError('method', `未対応の圧縮形式です (${entry.method})`)
  }
  if (out.length !== entry.usize) throw new ZipError('corrupt', `${entry.name} のサイズが一致しません`)
  if (crc32(out) !== entry.crc) throw new ZipError('crc', `${entry.name} のCRCが一致しません（破損）`)
  return out
}

/**
 * Build a stored (uncompressed) ZIP as an array of Blob parts.
 * Audio and JPEG are already compressed, so storing avoids CPU and memory spikes.
 */
export function createZip(files) {
  const enc = new TextEncoder()
  const parts = []
  const central = []
  let offset = 0
  for (const { name, data } of files) {
    const nameBytes = enc.encode(name)
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
    const crc = crc32(bytes)
    const local = new Uint8Array(30 + nameBytes.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x800, true)
    lv.setUint16(8, 0, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, bytes.length, true)
    lv.setUint32(22, bytes.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    parts.push(local, bytes)
    const cd = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(cd.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x800, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, bytes.length, true)
    cv.setUint32(24, bytes.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    cd.set(nameBytes, 46)
    central.push(cd)
    offset += local.length + bytes.length
    if (offset > 0xfffffff0) throw new ZipError('too-large', 'バックアップが4GBを超えます。分割してください')
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, central.length, true)
  ev.setUint16(10, central.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)
  if (central.length > 0xfffe) throw new ZipError('too-many', 'ファイル数が多すぎます')
  return [...parts, ...central, end]
}
