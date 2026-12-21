import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { readZip, extract, crc32, createZip, normalize, ZipError } from '../src/lib/zip.js'
import { parseOsu } from '../src/lib/osu.js'
import { Queue, formatTime, sortTracks, searchTracks, fold } from '../src/lib/queue.js'
import { osu, osz } from './fixtures.js'

test('crc32 matches known value', () => {
  assert.equal(crc32(strToU8('123456789')), 0xcbf43926)
})

test('readZip lists deflated and stored entries; extract verifies CRC', () => {
  const z = zipSync({ 'a.txt': strToU8('hello'.repeat(100)), 'dir/b.bin': [new Uint8Array([1, 2, 3]), { level: 0 }] })
  const zip = readZip(z)
  assert.deepEqual(zip.entries.map(e => e.name).sort(), ['a.txt', 'dir/b.bin'])
  const a = zip.entries.find(e => e.name === 'a.txt')
  assert.equal(new TextDecoder().decode(extract(zip, a, 1e6)), 'hello'.repeat(100))
  assert.deepEqual([...extract(zip, zip.entries.find(e => e.name === 'dir/b.bin'), 10)], [1, 2, 3])
})

test('extract rejects corrupted data (CRC / inflate error)', () => {
  const z = zipSync({ 'a.txt': [strToU8('abcdefgh'.repeat(50)), { level: 0 }] })
  const zip = readZip(z)
  const e = zip.entries[0]
  // flip a byte inside the stored data
  const start = e.local + 30 + 5
  z[start + 3] ^= 0xff
  assert.throws(() => extract(zip, e, 1e6), err => err instanceof ZipError && err.code === 'crc')
})

test('extract enforces size limit (zip bomb guard)', () => {
  const z = zipSync({ 'big.bin': new Uint8Array(5_000_000) })
  const zip = readZip(z)
  assert.throws(() => extract(zip, zip.entries[0], 1_000_000), err => err.code === 'oversized')
  // Lie about the uncompressed size in the central directory: inflate must still stop.
  const e = { ...zip.entries[0], usize: 1000 }
  assert.throws(() => extract(zip, e, 1_000_000_000), err => err instanceof ZipError)
})

test('readZip rejects non-zip and truncated input', () => {
  assert.throws(() => readZip(new Uint8Array(100)), err => err.code === 'not-zip')
  assert.throws(() => readZip(strToU8('not a zip at all, definitely not one at all')), err => err instanceof ZipError)
  const z = zipSync({ 'a.txt': strToU8('x') })
  assert.throws(() => readZip(z.slice(0, z.length - 10)), err => err instanceof ZipError)
})

test('normalize removes traversal', () => {
  assert.equal(normalize('../../etc/passwd'), 'etc/passwd')
  assert.equal(normalize('a\\b/./c'), 'a/b/c')
})

test('createZip output round-trips through readZip', async () => {
  const parts = createZip([{ name: '日本語.txt', data: strToU8('ok') }, { name: 'x/y.bin', data: new Uint8Array([9]) }])
  const buf = new Uint8Array(await new Blob(parts).arrayBuffer())
  const zip = readZip(buf)
  assert.equal(new TextDecoder().decode(extract(zip, zip.entries.find(e => e.name === '日本語.txt'), 10)), 'ok')
})

test('parseOsu reads metadata, background and BPM range', () => {
  const m = parseOsu(osu({ bpm: 180 }))
  assert.equal(m.title, 'Test Song')
  assert.equal(m.titleUnicode, 'テストソング')
  assert.equal(m.artistUnicode, 'テスター')
  assert.equal(m.audio, 'audio.wav')
  assert.equal(m.background, 'bg.png')
  assert.equal(m.bpm, 180)
  assert.equal(m.bpmMin, 180)
  assert.equal(m.bpmMax, 270)
  assert.equal(m.setId, 123)
  assert.equal(m.hitObjects, 2)
})

test('parseOsu rejects non-beatmaps and handles CRLF/BOM', () => {
  assert.equal(parseOsu('hello'), null)
  const m = parseOsu('\uFEFF' + osu().replace(/\n/g, '\r\n'))
  assert.equal(m.version, 'Normal')
  assert.equal(parseOsu(osu().replace(/AudioFilename: .*/, 'AudioFilename: ')), null)
})

test('Queue: next/prev/repeat/shuffle', () => {
  const q = new Queue({ ids: ['a', 'b', 'c'] })
  assert.equal(q.current, 'a')
  assert.equal(q.next(), 'b')
  assert.equal(q.next(), 'c')
  assert.equal(q.afterEnded(), null, 'repeat off stops at end')
  q.repeat = 'all'
  assert.equal(q.afterEnded(), 'a')
  q.repeat = 'one'
  assert.equal(q.afterEnded(), 'a')
  assert.equal(q.next(), 'b', 'user skip ignores repeat one')
  assert.equal(q.prev(), 'a')
  assert.equal(q.prev(), 'c', 'prev wraps')
  let r = 0.3
  const s = new Queue({ ids: ['a', 'b', 'c', 'd', 'e'], shuffle: true, random: () => (r = (r * 7.3) % 1) })
  assert.equal(s.current, 'a', 'shuffle keeps current first')
  assert.deepEqual([...s.order].sort(), ['a', 'b', 'c', 'd', 'e'])
  s.setShuffle(false)
  assert.deepEqual(s.order, ['a', 'b', 'c', 'd', 'e'])
  s.remove('a')
  assert.equal(s.length, 4)
  const restored = Queue.from(JSON.parse(JSON.stringify(q)))
  assert.equal(restored.current, q.current)
  assert.equal(q.cycleRepeat(), 'off')
})

test('formatTime', () => {
  assert.equal(formatTime(0), '0:00')
  assert.equal(formatTime(65.9), '1:05')
  assert.equal(formatTime(3725), '1:02:05')
  assert.equal(formatTime(NaN), '0:00')
})

test('search folds width and kana; sort orders', () => {
  const tracks = [
    { id: '1', title: 'Blue Zenith', artist: 'xi', addedAt: 1, bpm: 200 },
    { id: '2', title: 'Hikari', titleUnicode: 'ヒカリ', artist: 'Ａｂｃ', addedAt: 2, bpm: 150 }
  ]
  assert.equal(fold('ヒカリ'), 'ひかり')
  assert.deepEqual(searchTracks(tracks, 'ひかり').map(t => t.id), ['2'])
  assert.deepEqual(searchTracks(tracks, 'abc').map(t => t.id), ['2'])
  assert.deepEqual(searchTracks(tracks, 'blue xi').map(t => t.id), ['1'])
  assert.deepEqual(searchTracks(tracks, '').length, 2)
  assert.deepEqual(sortTracks(tracks, 'bpm').map(t => t.id), ['1', '2'])
  assert.deepEqual(sortTracks(tracks, 'added').map(t => t.id), ['2', '1'])
  assert.deepEqual(sortTracks(tracks, 'favorite', new Set(['1'])).map(t => t.id), ['1', '2'])
})

test('fixture osz is a valid zip', () => {
  const zip = readZip(osz())
  assert.ok(zip.entries.some(e => e.name.endsWith('.osu')))
})
