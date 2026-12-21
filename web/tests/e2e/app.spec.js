// End-to-end tests against the production build (vite preview, base /osu-wave/).
import { test, expect } from '@playwright/test'
import { writeFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { osz } from '../fixtures.js'

const dir = mkdtempSync(join(tmpdir(), 'osuwave-e2e-'))
const songA = join(dir, 'A Song.osz')
const songB = join(dir, 'B Song.osz')
const bad = join(dir, 'broken.osz')
// 30-second tracks: long enough that a slow CI runner never reaches the end of
// a track by accident. Tests that need the end-of-track behaviour seek there explicitly.
writeFileSync(songA, osz({ freq: 330, seconds: 30, charts: [{ version: 'Easy', title: 'Alpha', titleUnicode: 'アルファ', bpm: 150 }, { version: 'Hard', title: 'Alpha', titleUnicode: 'アルファ', bpm: 150 }] }))
writeFileSync(songB, osz({ freq: 550, seconds: 30, charts: [{ version: 'Normal', title: 'Beta', titleUnicode: 'ベータ', artist: 'Bob', artistUnicode: 'ボブ', bpm: 200, setId: 999 }] }))
writeFileSync(bad, 'this is not a zip file at all')

async function importFiles(page, files) {
  await page.goto('#/import')
  await page.locator('#osz-input').setInputFiles(files)
  await expect(page.locator('.log-sum')).toBeVisible({ timeout: 20000 })
}

test.beforeEach(async ({ page }) => {
  page.on('dialog', d => d.type() === 'prompt' ? d.accept('テストPL') : d.accept())
})

test('empty state, import, play, persist', async ({ page }) => {
  await page.goto('./')
  await expect(page.getByText('ようこそ')).toBeVisible()
  await importFiles(page, [songA, songB, bad])
  await expect(page.locator('.log-sum')).toContainText('追加 2')
  await expect(page.locator('.log-sum')).toContainText('失敗 1')
  await expect(page.locator('.err')).toContainText('ZIP')

  await page.goto('#/library')
  await expect(page.locator('.row')).toHaveCount(2)
  await expect(page.locator('.row-title').filter({ hasText: 'アルファ' })).toBeVisible()
  await expect(page.locator('.row .cover.has').first()).toBeVisible()

  // play
  await page.locator('.row', { hasText: 'ベータ' }).click()
  await expect(page.locator('.mini .row-title')).toHaveText('ベータ')
  await page.waitForFunction(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 0.2 }, null, { timeout: 15000 })
  await expect(page.locator('.row.current .row-title')).toHaveText('ベータ')

  // continuous playback: at the end of ベータ (first row) the next row starts
  await page.evaluate(() => { const a = document.querySelector('audio'); a.currentTime = a.duration - 0.3 })
  await expect(page.locator('.mini .row-title')).toHaveText('アルファ', { timeout: 10000 })
  await expect(page.locator('.row.current .row-title')).toHaveText('アルファ')
  await page.waitForFunction(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 0.1 }, null, { timeout: 15000 })

  // duplicate import is skipped
  await importFiles(page, [songA])
  await expect(page.locator('.log-sum')).toContainText('重複 1')

  // persistence across reloads
  await page.reload()
  await page.goto('#/library')
  await expect(page.locator('.row')).toHaveCount(2)
  await expect(page.locator('.mini .row-title')).toHaveText('アルファ')
})

test('player controls: speed, pitch, repeat, next/prev, seek', async ({ page }) => {
  await page.goto('./')
  await importFiles(page, [songA, songB])
  await page.goto('#/library')
  await page.locator('.row').first().click()
  await page.locator('.mini').click()
  const full = page.locator('#full')
  await expect(full).toHaveClass(/open/)
  await full.getByRole('button', { name: 'DT 1.5×' }).click()
  expect(await page.evaluate(() => { const a = document.querySelector('audio'); return [a.playbackRate, a.preservesPitch ?? a.webkitPreservesPitch] })).toEqual([1.5, true])
  await full.getByRole('button', { name: 'NC 1.5×' }).click()
  expect(await page.evaluate(() => { const a = document.querySelector('audio'); return [a.playbackRate, a.preservesPitch ?? a.webkitPreservesPitch] })).toEqual([1.5, false])
  await full.getByRole('button', { name: 'HT 0.75×' }).click()
  expect(await page.evaluate(() => document.querySelector('audio').playbackRate)).toBe(0.75)
  await full.getByRole('button', { name: '1.0×' }).click()

  const first = await full.locator('.full-title').textContent()
  await full.getByRole('button', { name: '次の曲' }).click()
  await expect(full.locator('.full-title')).not.toHaveText(first)
  await full.getByRole('button', { name: '前の曲' }).click()
  await expect(full.locator('.full-title')).toHaveText(first)

  await full.getByRole('button', { name: /リピート/ }).click()
  await expect(full.getByRole('button', { name: 'リピート: 全曲' })).toBeVisible()

  // ended → advances to next with repeat all
  await page.evaluate(() => { const a = document.querySelector('audio'); a.currentTime = Math.max(0, a.duration - 0.05) })
  await expect(full.locator('.full-title')).not.toHaveText(first, { timeout: 10000 })

  // pause / play
  await full.getByRole('button', { name: '一時停止' }).click()
  expect(await page.evaluate(() => document.querySelector('audio').paused)).toBe(true)
  await full.getByRole('button', { name: '閉じる' }).click()
  await expect(full).not.toHaveClass(/open/)
})

test('favorites, playlists, search, history', async ({ page }) => {
  await page.goto('./')
  await importFiles(page, [songA, songB])
  await page.goto('#/library')
  await page.locator('.row', { hasText: 'ベータ' }).getByRole('button', { name: 'お気に入り' }).click()
  await page.goto('#/favorites')
  await expect(page.locator('.row')).toHaveCount(1)

  await page.goto('#/playlists')
  await page.getByRole('button', { name: '新規作成' }).click()
  await expect(page.locator('.row-title', { hasText: 'テストPL' })).toBeVisible()
  await page.goto('#/library')
  await page.locator('.row', { hasText: 'アルファ' }).getByRole('button', { name: 'その他' }).click()
  await page.getByRole('button', { name: 'プレイリストに追加' }).click()
  await page.locator('.sheet-wrap.open').getByRole('button', { name: 'テストPL' }).click()
  await page.goto('#/playlists')
  await page.locator('.row', { hasText: 'テストPL' }).click()
  await expect(page.locator('.row')).toHaveCount(1)

  await page.goto('#/search')
  await page.locator('.search-input').fill('べーた')
  await expect(page.locator('.list .row')).toHaveCount(1)
  await page.locator('.search-input').fill('ﾎﾞﾌﾞ')
  await expect(page.locator('.list .row')).toHaveCount(1)
  await page.locator('.list .row').click()
  await page.waitForFunction(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 0.1 }, null, { timeout: 15000 })
  await page.goto('#/history')
  await expect(page.locator('.row')).toHaveCount(1, { timeout: 10000 })
})

test('backup → wipe → restore', async ({ page }) => {
  await page.goto('./')
  await importFiles(page, [songA, songB])
  await page.goto('#/library')
  await page.locator('.row', { hasText: 'アルファ' }).getByRole('button', { name: 'お気に入り' }).click()
  await page.goto('#/backup')
  await page.getByRole('button', { name: '完全バックアップを作成' }).click()
  const dl = page.waitForEvent('download')
  await page.locator('.backup-file').getByRole('button', { name: '保存' }).click()
  const file = join(dir, 'backup.zip')
  await (await dl).saveAs(file)
  expect(readFileSync(file).subarray(0, 2).toString()).toBe('PK')

  await page.goto('#/settings')
  await page.getByRole('button', { name: 'すべてのデータを削除' }).click()
  await page.goto('#/library')
  await expect(page.locator('.row')).toHaveCount(0)

  await page.goto('#/backup')
  await page.locator('#restore-input').setInputFiles([file])
  await expect(page.locator('.log-sum')).toContainText('曲 2', { timeout: 20000 })
  await page.goto('#/favorites')
  await expect(page.locator('.row')).toHaveCount(1)
})

test('works offline after first load (service worker)', async ({ page, context, browserName }) => {
  await page.goto('./')
  await importFiles(page, [songB])
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 })
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.brand')).toBeVisible()
  await expect(page.locator('#net')).toBeVisible()
  await page.goto('#/library')
  await page.locator('.row').first().click()
  await page.waitForFunction(() => { const a = document.querySelector('audio'); return a && !a.paused && a.currentTime > 0.1 }, null, { timeout: 15000 })
  await context.setOffline(false)
})

test('iPhone layout: no horizontal overflow, tab bar and mini player visible, landscape', async ({ page }) => {
  await page.goto('./')
  await importFiles(page, [songA])
  await page.goto('#/library')
  await page.locator('.row').first().click()
  for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 320, height: 568 }]) {
    await page.setViewportSize(size)
    for (const r of ['#/', '#/library', '#/settings', '#/backup', '#/import']) {
      await page.goto(r)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
      expect(overflow, `${r} at ${size.width}x${size.height}`).toBeLessThanOrEqual(1)
    }
    await expect(page.locator('.tabs')).toBeVisible()
    await expect(page.locator('.mini')).toBeVisible()
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.mini').click()
  await page.screenshot({ path: join(dir, 'player.png') })
})

test('manifest and icons are served with the right base path', async ({ page, request }) => {
  const res = await request.get('manifest.webmanifest')
  expect(res.ok()).toBeTruthy()
  const m = await res.json()
  expect(m.display).toBe('standalone')
  for (const i of m.icons) expect((await request.get(i.src)).ok()).toBeTruthy()
  expect((await request.get('sw.js')).ok()).toBeTruthy()
  expect((await request.get('icons/apple-touch-icon.png')).ok()).toBeTruthy()
  await page.goto('./')
  const external = []
  page.on('request', r => { if (!r.url().startsWith('http://127.0.0.1:4173/')) external.push(r.url()) })
  await page.reload(); await page.waitForTimeout(500)
  expect(external.filter(u => !u.startsWith('blob:') && !u.startsWith('data:'))).toEqual([])
})
