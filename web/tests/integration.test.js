// Integration: import → IndexedDB → backup → restore, using fake-indexeddb.
import 'fake-indexeddb/auto'
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { openDB, deleteDatabase, DB_NAME } from '../src/lib/db.js'
import { importOsz } from '../src/lib/importer.js'
import { createBackup, restoreBackup } from '../src/lib/backup.js'
import { osz, osu, wav } from './fixtures.js'

let store
beforeEach(async () => {
  store?.close()
  await deleteDatabase(indexedDB, DB_NAME)
  store = await openDB(indexedDB)
})

test('import .osz stores track, audio and cover', async () => {
  const r = await importOsz(osz({ charts: [{ version: 'Easy' }, { version: 'Hard', bpm: 200 }] }), { store, fileName: 'a.osz' })
  assert.equal(r.added.length, 1, 'difficulties sharing audio become one track')
  assert.equal(r.errors.length, 0)
  const [t] = await store.tracks()
  assert.equal(t.titleUnicode, 'テストソング')
  assert.equal(t.charts.length, 2)
  assert.equal(t.bpm, 180)
  assert.equal(t.bpmMax, 300)
  assert.equal(t.hasCover, true)
  assert.equal(t.audioType, 'audio/wav')
  const a = await store.audio(t.id)
  assert.ok(a.data.byteLength > 1000)
  assert.ok(await store.cover(t.id))
})

test('duplicate import is skipped', async () => {
  await importOsz(osz(), { store })
  const r = await importOsz(osz(), { store })
  assert.equal(r.added.length, 0)
  assert.equal(r.duplicates.length, 1)
  assert.equal(await store.count('tracks'), 1)
})

test('multiple audio files in one set become separate tracks', async () => {
  const files = { 'a.wav': wav({ freq: 300 }), 'b.wav': wav({ freq: 500 }),
    'x [A].osu': strToU8(osu({ audio: 'a.wav', version: 'A' })), 'x [B].osu': strToU8(osu({ audio: 'b.wav', version: 'B' })) }
  const r = await importOsz(zipSync(files), { store })
  assert.equal(r.added.length, 2)
})

test('missing audio and broken background are reported, not fatal', async () => {
  const files = { 'a.osu': strToU8(osu({ audio: 'nope.mp3' })), 'b.osu': strToU8(osu({ audio: 'ok.wav', bg: 'bad.jpg' })), 'ok.wav': wav(), 'other.wav': wav({ freq: 900 }), 'bad.jpg': strToU8('garbage') }
  const r = await importOsz(zipSync(files), { store })
  assert.equal(r.added.length, 1)
  assert.equal(r.errors.length, 1)
  const [t] = await store.tracks()
  assert.equal(t.hasCover, false)
})

test('invalid archives throw', async () => {
  await assert.rejects(importOsz(strToU8('not a zip, sorry, not even close'), { store }))
  await assert.rejects(importOsz(zipSync({ 'readme.txt': strToU8('x') }), { store }), /譜面/)
})

test('favorites, playlists, history, settings, removeTrack', async () => {
  await importOsz(osz({ freq: 300 }), { store })
  await importOsz(osz({ freq: 600 }), { store })
  const [a, b] = (await store.tracks()).map(t => t.id)
  await store.setFavorite(a, true)
  assert.ok((await store.favorites()).has(a))
  await store.savePlaylist({ id: 'p1', name: 'お気に入りミックス', createdAt: 1, items: [a, b, a] })
  assert.deepEqual((await store.playlists())[0].items, [a, b], 'dedupe items')
  await store.addHistory(a); await store.addHistory(b)
  assert.deepEqual((await store.history()).map(h => h.id), [b, a])
  await store.setSetting('rate', 1.5)
  assert.equal(await store.setting('rate'), 1.5)
  await store.removeTrack(a)
  assert.equal(await store.count('tracks'), 1)
  assert.deepEqual((await store.playlists())[0].items, [b])
  assert.equal((await store.favorites()).size, 0)
})

test('integrity check finds and repairs orphans', async () => {
  await importOsz(osz(), { store })
  const [t] = await store.tracks()
  await store.delete('audio', t.id)
  await store.put('covers', { id: 'f'.repeat(64), data: new ArrayBuffer(1), type: 'image/png' })
  await store.put('tracks', { broken: true, id: 1 })
  const rep = await store.integrity()
  assert.deepEqual(rep.missingAudio, [t.id])
  assert.equal(rep.orphanCovers.length, 1)
  assert.equal(rep.invalidTracks.length, 1)
  await store.integrity(true)
  const after = await store.integrity()
  assert.equal(after.missingAudio.length + after.orphanCovers.length + after.invalidTracks.length, 0)
})

test('full backup → wipe → restore round-trip', async () => {
  await importOsz(osz({ freq: 300 }), { store })
  await importOsz(osz({ freq: 600 }), { store })
  const ids = (await store.tracks()).map(t => t.id)
  await store.setFavorite(ids[0], true)
  await store.savePlaylist({ id: 'p', name: 'PL', createdAt: 1, items: ids })
  await store.setSetting('rate', 0.75)
  const parts = await createBackup(store, { includeAudio: true })
  assert.equal(parts.length, 1)
  await store.clearAll()
  assert.equal(await store.count('tracks'), 0)
  const bufs = await Promise.all(parts.map(p => p.arrayBuffer()))
  const rep = await restoreBackup(store, bufs)
  assert.equal(rep.tracks, 2)
  assert.equal(rep.errors.length, 0)
  assert.deepEqual((await store.tracks()).map(t => t.id).sort(), [...ids].sort())
  assert.ok((await store.favorites()).has(ids[0]))
  assert.deepEqual((await store.playlists())[0].items.sort(), [...ids].sort())
  assert.equal(await store.setting('rate'), 0.75)
  assert.ok(await store.cover(ids[0]))
})

test('split backup parts restore together; merge skips existing', async () => {
  await importOsz(osz({ freq: 300 }), { store })
  await importOsz(osz({ freq: 600 }), { store })
  const parts = await createBackup(store, { partBytes: 10 })
  assert.equal(parts.length, 2)
  const bufs = await Promise.all(parts.map(p => p.arrayBuffer()))
  const merged = await restoreBackup(store, bufs)
  assert.equal(merged.skipped, 2)
  await store.clearAll()
  const rep = await restoreBackup(store, bufs.reverse())
  assert.equal(rep.tracks, 2)
})

test('restore rejects tampered audio and foreign files', async () => {
  await importOsz(osz(), { store })
  const [part] = await createBackup(store)
  const bytes = new Uint8Array(await part.arrayBuffer())
  await assert.rejects(restoreBackup(store, [zipSync({ 'x.txt': strToU8('x') })]), /バックアップ/)
  // Corrupt one byte in the middle of the audio payload → CRC error recorded.
  await store.clearAll()
  bytes[Math.floor(bytes.length / 2)] ^= 0xff
  const rep = await restoreBackup(store, [bytes])
  assert.equal(rep.tracks, 0)
  assert.equal(rep.errors.length, 1)
})

test('metadata-only backup restores playlists without audio', async () => {
  await importOsz(osz(), { store })
  const [part] = await createBackup(store, { includeAudio: false })
  const rep = await restoreBackup(store, [await part.arrayBuffer()])
  assert.equal(rep.skipped, 1)
  await store.clearAll()
  const rep2 = await restoreBackup(store, [await part.arrayBuffer()])
  assert.equal(rep2.missingAudio, 1)
})

test('large .osz (≈40MB audio) imports within limits', async () => {
  const big = new Uint8Array(40 * 1024 * 1024)
  big.set(new TextEncoder().encode('ID3'), 0)
  for (let i = 3; i < big.length; i += 4096) big[i] = i & 0xff
  const file = zipSync({ 'big.mp3': [big, { level: 1 }], 'x.osu': strToU8(osu({ audio: 'big.mp3' })) })
  const t0 = Date.now()
  const r = await importOsz(file, { store })
  assert.equal(r.added.length, 1)
  assert.ok(Date.now() - t0 < 20000)
  const [t] = await store.tracks()
  assert.equal(t.audioSize, big.length)
  assert.equal(t.audioType, 'audio/mpeg')
})
