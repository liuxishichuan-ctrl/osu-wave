// Build verification: run after `npm run build`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const dist = new URL('../dist/', import.meta.url).pathname
const base = process.env.BASE_PATH || '/osu-wave/'
const read = f => readFileSync(join(dist, f), 'utf8')

test('dist exists with index, sw, manifest, icons', () => {
  for (const f of ['index.html', 'sw.js', 'manifest.webmanifest', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'fonts/manrope.woff2'])
    assert.ok(existsSync(join(dist, f)), f)
})

test('index.html uses the GitHub Pages base path and has iOS PWA meta', () => {
  const html = read('index.html')
  const assets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(m => m[1]).filter(u => u.includes('assets/'))
  assert.ok(assets.length >= 2)
  for (const a of assets) assert.ok(a.startsWith(base + 'assets/'), a)
  assert.match(html, /apple-mobile-web-app-capable/)
  assert.match(html, /viewport-fit=cover/)
  assert.match(html, /Content-Security-Policy/)
  assert.match(html, /rel="manifest" href="[^"]*manifest\.webmanifest"/)
})

test('service worker precaches every built file', () => {
  const sw = read('sw.js')
  const list = JSON.parse(sw.match(/const PRECACHE = (\[.*\])/)[1])
  assert.doesNotMatch(sw, /__VERSION__|__PRECACHE__/)
  const assets = readdirSync(join(dist, 'assets')).map(f => 'assets/' + f)
  for (const a of assets) assert.ok(list.includes(a), a)
  assert.ok(list.includes('index.html'))
})

test('manifest is valid for standalone install', () => {
  const m = JSON.parse(read('manifest.webmanifest'))
  assert.equal(m.display, 'standalone')
  assert.equal(m.start_url, './#/')
  assert.ok(m.icons.some(i => i.sizes === '512x512'))
  for (const i of m.icons) assert.ok(existsSync(join(dist, i.src)), i.src)
})

test('bundle makes no requests to external hosts', () => {
  for (const f of readdirSync(join(dist, 'assets'))) {
    const src = read('assets/' + f)
    const urls = [...src.matchAll(/https?:\/\/[^\s"'`)]+/g)].map(m => m[0]).filter(u => !u.startsWith('http://www.w3.org/'))
    assert.deepEqual(urls, [], f)
  }
})
