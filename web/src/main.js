import './style.css'
import { openDB, deleteDatabase, DB_NAME } from './lib/db.js'
import { importOsz, IMPORT_LIMITS } from './lib/importer.js'
import { createBackup, restoreBackup } from './lib/backup.js'
import { formatTime, sortTracks, searchTracks } from './lib/queue.js'
import { MODES } from './lib/osu.js'
import { Player } from './player.js'
import { h, put, icon, icons, toast, sheet, confirmBox, promptBox, bytes } from './ui/dom.js'
import { coverCache, thumbnail } from './ui/covers.js'
import { registerSW } from './sw-register.js'

const VERSION = import.meta.env.VITE_APP_VERSION || 'dev'

const state = {
  store: null,
  player: null,
  covers: null,
  tracks: [],
  byId: new Map(),
  favorites: new Set(),
  playlists: [],
  settings: {},
  route: '',
  libFilter: 'all',
  query: '',
  playerOpen: false,
  busy: false
}

const $ = sel => document.querySelector(sel)
const name = t => t?.titleUnicode || t?.title || '(無題)'
const artistOf = t => t?.artistUnicode || t?.artist || ''

// ---------------------------------------------------------------- boot
async function boot() {
  const root = $('#app')
  try {
    state.store = await openDB()
  } catch (e) {
    root.replaceChildren(fatal(e))
    return
  }
  state.covers = coverCache(state.store)
  state.player = new Player(state.store)
  state.settings = await state.store.settings()
  const p = state.player
  p.rate = state.settings.rate ?? 1
  p.preservePitch = state.settings.preservePitch ?? true
  p.volume = state.settings.volume ?? 1
  p.queue.repeat = state.settings.repeat || 'off'
  state.libSort = state.settings.sort || 'added'
  await reload()
  p.queue.repeat = state.settings.repeat || 'off'
  try { await p.restore(state.settings.session) } catch {}
  if (!p.volumeReadOnly) p.audio.volume = p.volume

  root.replaceChildren(
    h('header', { class: 'top' },
      h('a', { class: 'brand', href: '#/' }, h('span', { class: 'logo' }), h('b', {}, 'osu!wave'), h('small', {}, 'Web')),
      h('span', { id: 'net', class: 'net', hidden: navigator.onLine }, icon('offline'), 'オフライン'),
      h('a', { class: 'top-btn', href: '#/import', 'aria-label': 'インポート' }, icon('import')),
      h('a', { class: 'top-btn', href: '#/settings', 'aria-label': '設定' }, icon('settings'))),
    h('main', { id: 'view', tabindex: '-1' }),
    h('div', { id: 'mini' }),
    h('nav', { class: 'tabs', id: 'tabs' },
      tab('#/', 'home', 'ホーム'), tab('#/library', 'library', 'ライブラリ'), tab('#/search', 'search', '検索'),
      tab('#/playlists', 'playlist', 'プレイリスト'), tab('#/favorites', 'heart', 'お気に入り')),
    h('div', { id: 'full', class: 'full', 'aria-hidden': 'true' }))

  // First touch unlocks audio on iOS (must happen inside a gesture).
  document.addEventListener('pointerdown', () => p.unlock(), { capture: true, passive: true })
  document.addEventListener('touchend', () => p.unlock(), { capture: true, passive: true })

  p.addEventListener('change', () => { renderMini(); if (state.playerOpen) renderFull() })
  p.addEventListener('time', () => updateTime())
  p.addEventListener('track', () => { highlight(); coverForSession() })
  p.addEventListener('library', () => { if (['', 'history'].includes(routeName())) render() })
  window.addEventListener('online', net); window.addEventListener('offline', net)
  window.addEventListener('hashchange', render)
  // iOS: re-sync after returning from background / lock screen.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { renderMini(); if (state.playerOpen) renderFull() } })
  render()
  renderMini()
  setTimeout(probeDurations, 1500)
  registerSW(update => {
    const bar = h('div', { class: 'update' }, '新しいバージョンがあります',
      h('button', { onclick: () => update() }, '更新'))
    document.body.append(bar)
  })
  requestPersist()
}

function fatal(e) {
  return h('div', { class: 'fatal' },
    h('h1', {}, 'データベースを開けませんでした'),
    h('p', {}, e?.message || String(e)),
    h('p', { class: 'muted' }, 'プライベートブラウズ中はデータを保存できません。通常のタブかホーム画面のアプリから開いてください。'),
    h('button', { class: 'btn', onclick: () => location.reload() }, '再読み込み'),
    h('button', { class: 'btn danger', onclick: async () => {
      if (!await confirmBox('保存データをすべて削除して初期化します。元に戻せません。よろしいですか？')) return
      try { await deleteDatabase(indexedDB, DB_NAME) } catch {}
      location.reload()
    } }, 'データを初期化'))
}

async function requestPersist() {
  try {
    if (navigator.storage?.persisted && !(await navigator.storage.persisted())) await navigator.storage.persist()
  } catch {}
}

async function reload() {
  const s = state.store
  state.tracks = await s.tracks()
  state.byId = new Map(state.tracks.map(t => [t.id, t]))
  state.favorites = await s.favorites()
  state.playlists = await s.playlists()
  state.player.setLibrary(state.tracks)
}

// Fill in missing durations in the background (one track at a time).
let probing = false
async function probeDurations() {
  if (probing) return
  probing = true
  const probe = document.createElement('audio')
  probe.preload = 'metadata'
  probe.muted = true
  let changed = 0
  for (const t of state.tracks.filter(t => !t.duration).slice(0, 300)) {
    const rec = await state.store.audio(t.id).catch(() => null)
    if (!rec) continue
    const url = URL.createObjectURL(new Blob([rec.data], { type: rec.type }))
    const d = await new Promise(resolve => {
      const done = v => { clearTimeout(timer); probe.onloadedmetadata = probe.onerror = null; resolve(v) }
      const timer = setTimeout(() => done(NaN), 5000)
      probe.onloadedmetadata = () => done(probe.duration)
      probe.onerror = () => done(NaN)
      probe.src = url
    })
    URL.revokeObjectURL(url)
    if (Number.isFinite(d) && d > 0) {
      t.duration = d; changed++
      await state.store.updateTrack(t.id, { duration: d }).catch(() => {})
      const cell = document.querySelector(`.row[data-id="${t.id}"] .row-time`)
      if (cell) cell.textContent = formatTime(d)
    }
  }
  probe.removeAttribute('src'); probe.load()
  probing = false
}

function net() { const el = $('#net'); if (el) el.hidden = navigator.onLine }

function tab(href, ic, label) {
  return h('a', { href, class: 'tab', 'data-route': href }, icon(ic), h('span', {}, label))
}

function routeName() { return (location.hash.replace(/^#\/?/, '').split('/')[0]) || '' }

// ---------------------------------------------------------------- router
const VIEWS = {
  '': viewHome, library: viewLibrary, search: viewSearch, favorites: viewFavorites,
  playlists: viewPlaylists, playlist: viewPlaylist, import: viewImport, settings: viewSettings, backup: viewBackup, history: viewHistory
}

function render() {
  const [r, arg] = location.hash.replace(/^#\/?/, '').split('/')
  const fn = VIEWS[r || ''] || viewHome
  const view = $('#view')
  view.replaceChildren(fn(decodeURIComponent(arg || '')))
  for (const a of document.querySelectorAll('.tab')) {
    const target = a.dataset.route.replace(/^#\/?/, '')
    a.classList.toggle('active', target === (r || '') || (target === 'playlists' && r === 'playlist'))
  }
  if (state.route !== r) { view.scrollTop = 0; window.scrollTo(0, 0) }
  state.route = r
  highlight()
}

// ---------------------------------------------------------------- rows
function coverEl(t, cls = 'cover') {
  const el = h('div', { class: cls }, !t?.hasCover && icon('music'))
  return state.covers.attach(el, t)
}

function trackRow(t, list, opts = {}) {
  const fav = state.favorites.has(t.id)
  const meta = [artistOf(t), t.bpm && Math.round(t.bpm) + ' BPM'].filter(Boolean).join(' · ')
  return h('div', { class: 'row', 'data-id': t.id, role: 'button', tabindex: '0',
    onclick: e => { if (e.target.closest('.row-btn')) return; playFrom(list, t.id) },
    onkeydown: e => { if (e.key === 'Enter') playFrom(list, t.id) } },
    coverEl(t),
    h('div', { class: 'row-text' }, h('div', { class: 'row-title' }, name(t)), h('div', { class: 'row-sub' }, meta)),
    h('span', { class: 'row-time' }, t.duration ? formatTime(t.duration) : ''),
    opts.extra,
    h('button', { class: 'row-btn heart' + (fav ? ' on' : ''), 'aria-label': fav ? 'お気に入り解除' : 'お気に入り', html: fav ? icons.heartFill : icons.heart, onclick: () => toggleFav(t.id) }),
    h('button', { class: 'row-btn', 'aria-label': 'その他', html: icons.more, onclick: () => trackMenu(t, opts) }))
}

function trackList(tracks, opts = {}) {
  if (!tracks.length) return h('p', { class: 'empty' }, opts.empty || '曲がありません')
  const ids = tracks.map(t => t.id)
  return h('div', { class: 'list' }, tracks.map(t => trackRow(t, ids, opts)))
}

function highlight() {
  const id = state.player?.track?.id
  for (const r of document.querySelectorAll('.row')) r.classList.toggle('current', r.dataset.id === id)
}

async function playFrom(ids, id) {
  state.player.unlock()
  await state.player.playList(ids, id)
}

async function toggleFav(id) {
  const on = !state.favorites.has(id)
  await state.store.setFavorite(id, on)
  on ? state.favorites.add(id) : state.favorites.delete(id)
  render(); renderMini(); if (state.playerOpen) renderFull()
}

function trackMenu(t, opts = {}) {
  const items = [
    { label: '次に再生', run: () => { const q = state.player.queue; const at = q.index + 1; q.order.splice(at, 0, t.id); if (!q.source.includes(t.id)) q.source.push(t.id); toast('次に再生します') } },
    { label: 'プレイリストに追加', run: () => addToPlaylist(t.id) },
    { label: '曲の情報', run: () => info(t) }
  ]
  if (opts.playlist) items.push(
    { label: '上へ移動', run: () => movePl(opts.playlist, t.id, -1) },
    { label: '下へ移動', run: () => movePl(opts.playlist, t.id, 1) },
    { label: 'プレイリストから外す', danger: true, run: () => removeFromPl(opts.playlist, t.id) })
  items.push({ label: 'ライブラリから削除', danger: true, run: () => removeTrack(t) })
  sheet(name(t), items)
}

function info(t) {
  const lines = [
    ['タイトル', name(t)], ['ローマ字', t.title], ['アーティスト', artistOf(t)], ['マッパー', t.creator],
    ['BPM', t.bpm ? (t.bpmMin ? `${t.bpm}（${t.bpmMin}–${t.bpmMax}）` : t.bpm) : '-'],
    ['長さ', t.duration ? formatTime(t.duration) : '-'], ['難易度', (t.charts || []).map(c => `${c.version} (${MODES[c.mode] || ''})`).join(', ')],
    ['ソース', t.source], ['形式', `${t.audioType} / ${bytes(t.audioSize)}`], ['BeatmapSet ID', t.setId],
    ['再生回数', t.playCount || 0], ['追加日', new Date(t.addedAt).toLocaleString('ja-JP')], ['ファイル', t.fileName]
  ].filter(([, v]) => v !== undefined && v !== '')
  sheet('', [])
  const s = document.querySelector('.sheet-wrap:last-child .sheet')
  s.prepend(h('dl', { class: 'info' }, lines.map(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))])))
}

async function removeTrack(t) {
  if (!await confirmBox(`「${name(t)}」を削除しますか？この端末から音声データも削除されます。`)) return
  if (state.player.track?.id === t.id) { state.player.pause() }
  await state.store.removeTrack(t.id)
  state.covers.forget(t.id)
  await reload(); render(); toast('削除しました')
}

// ---------------------------------------------------------------- home
function viewHome() {
  const recent = [...state.tracks].sort((a, b) => b.addedAt - a.addedAt).slice(0, 12)
  const lastBackup = state.settings.lastBackup
  const needsBackup = state.tracks.length > 0 && !!(!lastBackup || state.tracks.some(t => t.addedAt > lastBackup))
  const frag = h('div', { class: 'page' },
    h('h1', { class: 'title' }, 'ホーム'),
    !state.tracks.length && h('div', { class: 'hero' },
      h('div', { class: 'hero-logo' }),
      h('h2', {}, 'ようこそ'),
      h('p', {}, '.osz ファイルを取り込むと、この iPhone に保存してオフラインでも再生できます。'),
      h('a', { class: 'btn primary', href: '#/import' }, icon('import'), '.osz をインポート')),
    needsBackup && h('a', { class: 'notice', href: '#/backup' }, icon('backup'),
      h('span', {}, lastBackup ? '前回のバックアップ以降に曲が追加されています。' : 'まだバックアップがありません。', h('b', {}, 'バックアップする'))),
    state.tracks.length > 0 ? [
      h('div', { class: 'stats' },
        stat(state.tracks.length, '曲'), stat(state.favorites.size, 'お気に入り'), stat(state.playlists.length, 'プレイリスト')),
      h('div', { class: 'quick' },
        h('button', { class: 'btn primary', onclick: () => { state.player.unlock(); playShuffle(state.tracks) } }, icon('shuffle'), 'シャッフル再生'),
        h('a', { class: 'btn', href: '#/import' }, icon('import'), 'インポート')),
      h('h2', { class: 'section' }, '最近追加した曲', h('a', { href: '#/library' }, 'すべて')),
      h('div', { class: 'shelf' }, recent.map(t => h('button', { class: 'tile', onclick: () => playFrom(recent.map(x => x.id), t.id) },
        coverEl(t, 'cover big'), h('div', { class: 'tile-title' }, name(t)), h('div', { class: 'tile-sub' }, artistOf(t))))),
      h('h2', { class: 'section' }, '最近再生した曲', h('a', { href: '#/history' }, '履歴')),
      h('div', { id: 'home-history' })
    ] : null)
  if (state.tracks.length) state.store.history(40).then(hist => {
    const seen = new Set(), list = []
    for (const x of hist) if (!seen.has(x.id) && state.byId.has(x.id)) { seen.add(x.id); list.push(state.byId.get(x.id)) }
    const el = document.getElementById('home-history')
    el?.replaceChildren(trackList(list.slice(0, 8), { empty: 'まだ再生履歴がありません' }))
    highlight()
  })
  return frag
}

function stat(n, label) { return h('div', { class: 'stat' }, h('b', {}, String(n)), h('span', {}, label)) }

function playShuffle(tracks) {
  const ids = tracks.map(t => t.id)
  if (!ids.length) return
  const p = state.player
  p.queue.shuffle = true
  p.queue.set(ids, ids[Math.floor(Math.random() * ids.length)])
  state.store.setSetting('shuffle', true)
  p.load(p.queue.current)
}

// ---------------------------------------------------------------- library
const SORTS = { added: '追加日', title: '曲名', artist: 'アーティスト', bpm: 'BPM', duration: '長さ', plays: '再生回数', favorite: 'お気に入り優先' }

function viewLibrary() {
  const filter = state.libFilter
  let tracks = state.tracks
  if (filter === 'fav') tracks = tracks.filter(t => state.favorites.has(t.id))
  if (filter === 'played') tracks = tracks.filter(t => t.playCount > 0)
  tracks = sortTracks(tracks, filter === 'played' ? 'plays' : state.libSort, state.favorites)
  const chip = (key, label) => h('button', { class: 'chip' + (filter === key ? ' on' : ''), onclick: () => { state.libFilter = key; render() } }, label)
  return h('div', { class: 'page' },
    h('div', { class: 'title-row' }, h('h1', { class: 'title' }, 'ライブラリ'),
      h('label', { class: 'sort' }, icon('sort'), h('select', { 'aria-label': '並び替え', onchange: e => { state.libSort = e.target.value; state.store.setSetting('sort', state.libSort); render() } },
        Object.entries(SORTS).map(([k, v]) => h('option', { value: k, selected: state.libSort === k }, v))))),
    h('a', { class: 'search-box', href: '#/search' }, icon('search'), h('span', {}, '曲名・アーティストで検索')),
    h('div', { class: 'chips' }, chip('all', 'すべて'), chip('fav', '♡ お気に入り'), chip('played', 'よく聴く')),
    h('div', { class: 'list-head' }, h('span', {}, `${tracks.length} 曲`),
      tracks.length > 0 && h('button', { class: 'link', onclick: () => playShuffle(tracks) }, icon('shuffle'), 'シャッフル')),
    trackList(tracks, { empty: filter === 'all' ? 'まだ曲がありません。右上のボタンから .osz をインポートしてください。' : '該当する曲がありません' }))
}

function viewFavorites() {
  const tracks = sortTracks(state.tracks.filter(t => state.favorites.has(t.id)), 'favorite', state.favorites)
  return h('div', { class: 'page' },
    h('div', { class: 'title-row' }, h('h1', { class: 'title' }, 'お気に入り'),
      tracks.length > 0 && h('button', { class: 'link', onclick: () => playShuffle(tracks) }, icon('shuffle'), 'シャッフル')),
    trackList(tracks, { empty: '曲の ♡ をタップするとここに表示されます' }))
}

async function viewHistoryFill(el) {
  const hist = await state.store.history(300)
  el.replaceChildren(hist.length ? h('div', { class: 'list' }, hist.filter(x => state.byId.has(x.id)).map(x => {
    const t = state.byId.get(x.id)
    return trackRow(t, [t.id], { extra: h('span', { class: 'row-when' }, new Date(x.at).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })) })
  })) : h('p', { class: 'empty' }, '再生履歴はまだありません'))
  highlight()
}
function viewHistory() {
  const box = h('div')
  viewHistoryFill(box)
  return h('div', { class: 'page' },
    h('div', { class: 'title-row' }, h('h1', { class: 'title' }, '再生履歴'),
      h('button', { class: 'link', onclick: async () => { if (await confirmBox('再生履歴を消去しますか？')) { await state.store.clearHistory(); render() } } }, '消去')),
    box)
}

// ---------------------------------------------------------------- search
function viewSearch() {
  const results = h('div')
  const input = h('input', { type: 'search', class: 'search-input', placeholder: '曲名・アーティスト・マッパー・タグ', value: state.query, enterkeyhint: 'search', autocomplete: 'off',
    oninput: e => { state.query = e.target.value; update() } })
  const update = () => {
    const found = state.query.trim() ? searchTracks(sortTracks(state.tracks, 'title'), state.query) : []
    put(results, (state.query.trim()
      ? [h('div', { class: 'list-head' }, h('span', {}, `${found.length} 件`)), trackList(found, { empty: '見つかりませんでした' })]
      : h('p', { class: 'empty' }, 'ひらがな・カタカナ、全角・半角の違いは区別しません')))
    highlight()
  }
  update()
  setTimeout(() => { if (!state.query) input.focus() }, 50)
  return h('div', { class: 'page' }, h('h1', { class: 'title' }, '検索'), h('label', { class: 'search-box' }, icon('search'), input), results)
}

// ---------------------------------------------------------------- playlists
function viewPlaylists() {
  return h('div', { class: 'page' },
    h('div', { class: 'title-row' }, h('h1', { class: 'title' }, 'プレイリスト'),
      h('button', { class: 'link', onclick: () => createPlaylist() }, icon('plus'), '新規作成')),
    state.playlists.length ? h('div', { class: 'list' }, state.playlists.map(p => {
      const first = state.byId.get(p.items.find(id => state.byId.has(id)))
      return h('a', { class: 'row', href: '#/playlist/' + encodeURIComponent(p.id) }, coverEl(first),
        h('div', { class: 'row-text' }, h('div', { class: 'row-title' }, p.name), h('div', { class: 'row-sub' }, `${p.items.filter(id => state.byId.has(id)).length} 曲`)))
    })) : h('p', { class: 'empty' }, 'プレイリストはまだありません'))
}

async function createPlaylist(withTrack) {
  const nameValue = (await promptBox('プレイリスト名', '新しいプレイリスト'))?.trim()
  if (!nameValue) return null
  const p = { id: 'pl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: nameValue.slice(0, 100), createdAt: Date.now(), items: withTrack ? [withTrack] : [] }
  await state.store.savePlaylist(p)
  await reload(); render()
  toast('作成しました')
  return p
}

function addToPlaylist(id) {
  sheet('プレイリストに追加', [
    ...state.playlists.map(p => ({ label: p.name, run: async () => {
      if (p.items.includes(id)) return toast('すでに追加されています')
      await state.store.savePlaylist({ ...p, items: [...p.items, id] }); await reload(); render(); toast(`「${p.name}」に追加しました`)
    } })),
    { label: '＋ 新しいプレイリスト', run: () => createPlaylist(id) }
  ])
}

async function movePl(p, id, dir) {
  const items = [...p.items]; const i = items.indexOf(id); const j = i + dir
  if (i < 0 || j < 0 || j >= items.length) return
  ;[items[i], items[j]] = [items[j], items[i]]
  await state.store.savePlaylist({ ...p, items }); await reload(); render()
}
async function removeFromPl(p, id) {
  await state.store.savePlaylist({ ...p, items: p.items.filter(x => x !== id) }); await reload(); render()
}

function viewPlaylist(id) {
  const p = state.playlists.find(x => x.id === id)
  if (!p) return h('div', { class: 'page' }, h('p', { class: 'empty' }, 'プレイリストが見つかりません'), h('a', { class: 'btn', href: '#/playlists' }, '戻る'))
  const tracks = p.items.map(i => state.byId.get(i)).filter(Boolean)
  return h('div', { class: 'page' },
    h('a', { class: 'back', href: '#/playlists' }, icon('back'), 'プレイリスト'),
    h('div', { class: 'title-row' }, h('h1', { class: 'title' }, p.name),
      h('button', { class: 'row-btn', 'aria-label': 'プレイリストの操作', html: icons.more, onclick: () => sheet(p.name, [
        { label: '名前を変更', run: async () => { const n = (await promptBox('新しい名前', p.name))?.trim(); if (n) { await state.store.savePlaylist({ ...p, name: n.slice(0, 100) }); await reload(); render() } } },
        { label: 'プレイリストを削除', danger: true, run: async () => { if (await confirmBox(`「${p.name}」を削除しますか？（曲は削除されません）`)) { await state.store.delete('playlists', p.id); await reload(); location.hash = '#/playlists' } } }
      ]) })),
    tracks.length > 0 && h('div', { class: 'quick' },
      h('button', { class: 'btn primary', onclick: () => { state.player.queue.setShuffle(false); playFrom(tracks.map(t => t.id), tracks[0].id) } }, icon('play'), '再生'),
      h('button', { class: 'btn', onclick: () => playShuffle(tracks) }, icon('shuffle'), 'シャッフル')),
    trackList(tracks, { playlist: p, empty: '曲の「…」メニューから追加できます' }))
}

// ---------------------------------------------------------------- import
function viewImport() {
  const log = h('div', { class: 'import-log' })
  const input = h('input', { type: 'file', multiple: true, id: 'osz-input', class: 'visually-hidden', onchange: e => runImport([...e.target.files], log, e.target) })
  return h('div', { class: 'page' },
    h('h1', { class: 'title' }, 'インポート'),
    h('label', { class: 'dropzone', for: 'osz-input' }, icon('import', 'xl'),
      h('b', {}, '.osz ファイルを選択'), h('span', {}, '「ファイル」アプリから選べます。複数選択できます。'), input),
    h('ul', { class: 'hints' },
      h('li', {}, '選択画面で「ファイルを選択」を選び、.osz を保存した場所を開いてください。'),
      h('li', {}, `1ファイルの上限は ${IMPORT_LIMITS.osz >> 20}MB です。大きなファイルは時間がかかります。`),
      h('li', {}, '同じ音声の曲は重複して取り込まれません。'),
      h('li', {}, 'ogg 形式の音声は iOS のバージョンによっては再生できません。')),
    log)
}

async function runImport(files, log, input) {
  if (state.busy) return toast('処理中です')
  files = files.filter(f => f && f.size)
  if (!files.length) return
  state.busy = true
  const total = { added: 0, dup: 0, failed: 0 }
  log.replaceChildren()
  for (const f of files) {
    const line = h('div', { class: 'log-line' }, h('b', {}, f.name), h('span', { class: 'muted' }, ' 読み込み中…'))
    log.append(line)
    const status = line.lastChild
    try {
      if (!/\.(osz|zip)$/i.test(f.name)) throw new Error('.osz ファイルではありません')
      if (f.size > IMPORT_LIMITS.osz) throw new Error(`大きすぎます（${bytes(f.size)}）`)
      const buf = await f.arrayBuffer()
      status.textContent = ' 展開中…'
      const r = await importOsz(buf, { store: state.store, thumbnail, fileName: f.name })
      total.added += r.added.length; total.dup += r.duplicates.length
      status.textContent = ' ' + [r.added.length && `${r.added.length}曲追加`, r.duplicates.length && `${r.duplicates.length}曲は取込済み`, !r.added.length && !r.duplicates.length && '追加なし'].filter(Boolean).join('、')
      status.className = r.added.length ? 'ok' : 'muted'
      for (const err of r.errors) line.append(h('div', { class: 'warn' }, err))
    } catch (e) {
      total.failed++
      status.textContent = ' 失敗: ' + (e.message || e)
      status.className = 'err'
      if (e?.code === 'quota') break
    }
  }
  state.busy = false
  if (input) input.value = ''
  await reload()
  probeDurations()
  log.append(h('div', { class: 'log-sum' }, `完了: 追加 ${total.added} / 重複 ${total.dup} / 失敗 ${total.failed}`),
    total.added ? h('a', { class: 'btn primary', href: '#/library' }, 'ライブラリを見る') : null)
  toast(`${total.added}曲を追加しました`)
}

// ---------------------------------------------------------------- settings
function viewSettings() {
  const p = state.player
  const storage = h('div', { class: 'card' }, '計算中…')
  fillStorage(storage)
  const sw = navigator.serviceWorker?.controller ? '有効' : '未登録（初回読み込み後に有効）'
  return h('div', { class: 'page' },
    h('h1', { class: 'title' }, '設定'),
    h('h2', { class: 'section' }, '再生'),
    h('div', { class: 'card' },
      h('label', { class: 'switch' }, h('span', {}, '速度変更時に音程を保つ', h('small', {}, 'オフにするとナイトコア（NC）風に音程も変わります')),
        h('input', { type: 'checkbox', checked: p.preservePitch, onchange: e => p.setPreservePitch(e.target.checked) })),
      h('label', { class: 'switch' }, h('span', {}, 'アプリ内音量を使う', h('small', {}, p.volumeReadOnly
        ? 'iOS では通常、音量は本体ボタンでのみ変えられます。オンにすると Web Audio 経由でアプリ内の音量バーが効きますが、画面ロック中の再生が止まることがあります。'
        : 'このブラウザでは音量バーがそのまま使えます。')),
        h('input', { type: 'checkbox', checked: !!state.settings.webAudioVolume, disabled: !p.volumeReadOnly, onchange: e => {
          state.settings.webAudioVolume = e.target.checked
          state.store.setSetting('webAudioVolume', e.target.checked)
          if (e.target.checked) { p.enableWebAudio() ? toast('アプリ内音量を有効にしました') : toast('有効にできませんでした') }
          else toast('次回起動時から本体音量に戻ります')
        } }))),
    h('h2', { class: 'section' }, 'データ'),
    storage,
    h('div', { class: 'card links' },
      h('a', { href: '#/backup' }, icon('backup'), 'バックアップと復元'),
      h('a', { href: '#/history' }, icon('repeat'), '再生履歴'),
      h('button', { onclick: () => checkIntegrity() }, icon('settings'), 'データの整合性チェック'),
      h('button', { class: 'danger', onclick: () => wipe() }, icon('trash'), 'すべてのデータを削除')),
    h('h2', { class: 'section' }, 'アプリ情報'),
    h('div', { class: 'card about' },
      h('p', {}, h('b', {}, 'osu!wave Custom Web Edition'), ` v${VERSION}`),
      h('p', { class: 'muted' }, 'tohrumeow/osu-wave（MIT License）をもとにした非公式の Web 版です。osu! は ppy Pty Ltd の商標です。'),
      h('p', { class: 'muted' }, '外部サーバーへの通信は行いません。曲やデータはこの端末の中にだけ保存されます。'),
      h('p', { class: 'muted' }, `オフライン機能: ${sw} / ネット接続: ${navigator.onLine ? 'あり' : 'なし'}`),
      h('p', { class: 'muted' }, 'フォント: Manrope（SIL Open Font License 1.1）')))
}

async function fillStorage(el) {
  let est = {}, persisted = null
  try { est = await navigator.storage?.estimate?.() || {} } catch {}
  try { persisted = await navigator.storage?.persisted?.() } catch {}
  const audioTotal = state.tracks.reduce((n, t) => n + (t.audioSize || 0), 0)
  const pct = est.quota ? Math.min(100, (est.usage / est.quota) * 100) : 0
  put(el,
    h('div', { class: 'kv' }, h('span', {}, '曲数'), h('b', {}, `${state.tracks.length} 曲`)),
    h('div', { class: 'kv' }, h('span', {}, '音声データ'), h('b', {}, bytes(audioTotal))),
    est.usage != null && h('div', { class: 'kv' }, h('span', {}, '使用量 / 上限（目安）'), h('b', {}, `${bytes(est.usage)} / ${bytes(est.quota)}`)),
    est.quota && h('div', { class: 'meter' }, h('i', { style: { width: pct + '%' } })),
    h('div', { class: 'kv' }, h('span', {}, '永続化'), h('b', {}, persisted == null ? '不明' : persisted ? '有効' : '未許可')),
    h('p', { class: 'muted small' }, 'iOS は空き容量が少ないときや長期間使わないときにデータを消すことがあります。定期的にバックアップしてください。ホーム画面に追加したアプリの方が消えにくくなります。'),
    persisted === false && h('button', { class: 'btn', onclick: async () => { await requestPersist(); fillStorage(el) } }, '永続化をリクエスト'))
}

async function checkIntegrity() {
  const r = await state.store.integrity(false)
  const problems = r.invalidTracks.length + r.missingAudio.length + r.orphanAudio.length + r.orphanCovers.length
  if (!problems) return toast('問題は見つかりませんでした', 'ok')
  const msg = `破損した曲情報 ${r.invalidTracks.length} 件、音声のない曲 ${r.missingAudio.length} 件、不要な音声 ${r.orphanAudio.length} 件、不要な画像 ${r.orphanCovers.length} 件が見つかりました。修復（該当データの削除）しますか？`
  if (!await confirmBox(msg)) return
  await state.store.integrity(true)
  await reload(); render(); toast('修復しました', 'ok')
}

async function wipe() {
  if (!await confirmBox('すべての曲・プレイリスト・設定を削除します。元に戻せません。先にバックアップすることをおすすめします。続けますか？')) return
  if (!await confirmBox('本当に削除しますか？')) return
  state.player.pause()
  await state.store.clearAll()
  await reload(); location.hash = '#/'; render(); renderMini(); toast('削除しました')
}

// ---------------------------------------------------------------- backup
function viewBackup() {
  const out = h('div', { class: 'import-log' })
  const last = state.settings.lastBackup
  const audioTotal = state.tracks.reduce((n, t) => n + (t.audioSize || 0), 0)
  let part = 500
  const restoreInput = h('input', { type: 'file', multiple: true, id: 'restore-input', class: 'visually-hidden', onchange: e => runRestore([...e.target.files], out, e.target) })
  return h('div', { class: 'page' },
    h('a', { class: 'back', href: '#/settings' }, icon('back'), '設定'),
    h('h1', { class: 'title' }, 'バックアップと復元'),
    h('p', { class: 'muted' }, last ? `前回のバックアップ: ${new Date(last).toLocaleString('ja-JP')}` : 'まだバックアップしていません。'),
    h('div', { class: 'card' },
      h('h3', {}, '完全バックアップ'),
      h('p', { class: 'muted small' }, `音声・ジャケット・お気に入り・プレイリスト・設定を ZIP にまとめます（約 ${bytes(audioTotal)}）。「ファイルに保存」で iCloud Drive などに保存してください。`),
      h('label', { class: 'kv' }, h('span', {}, '1ファイルの最大サイズ'),
        h('select', { onchange: e => { part = Number(e.target.value) } }, [200, 500, 1000].map(n => h('option', { value: n, selected: n === 500 }, n + ' MB')))),
      h('button', { class: 'btn primary', onclick: () => runBackup(true, part, out) }, icon('backup'), '完全バックアップを作成')),
    h('div', { class: 'card' },
      h('h3', {}, '設定だけバックアップ'),
      h('p', { class: 'muted small' }, '曲の一覧・お気に入り・プレイリスト・設定のみ（音声なし・小容量）。曲は .osz から再インポートすると紐付きます。'),
      h('button', { class: 'btn', onclick: () => runBackup(false, part, out) }, '設定のみバックアップ')),
    h('div', { class: 'card' },
      h('h3', {}, '復元'),
      h('p', { class: 'muted small' }, '分割したバックアップは、すべてのファイルを一度に選択してください。既存のデータは残したまま追加します。'),
      h('label', { class: 'btn', for: 'restore-input' }, 'バックアップファイルを選択', restoreInput)),
    out)
}

async function runBackup(includeAudio, partMB, out) {
  if (state.busy) return
  state.busy = true
  out.replaceChildren(h('div', { class: 'log-line' }, '作成中…'))
  try {
    const parts = await createBackup(state.store, { includeAudio, partBytes: partMB * 1024 * 1024,
      onProgress: (n, t) => { out.firstChild.textContent = `作成中… ${n}/${t}` } })
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
    const files = parts.map((b, i) => new File([b], `osuwave-backup-${stamp}${includeAudio ? '' : '-settings'}${parts.length > 1 ? `-part${i + 1}of${parts.length}` : ''}.zip`, { type: 'application/zip' }))
    out.replaceChildren(h('div', { class: 'log-sum' }, `${files.length} ファイルを作成しました（合計 ${bytes(files.reduce((n, f) => n + f.size, 0))}）`))
    for (const f of files) out.append(h('div', { class: 'backup-file' }, h('span', {}, f.name, h('small', {}, ' ' + bytes(f.size))),
      h('button', { class: 'btn primary', onclick: () => saveFile(f) }, '保存')))
    state.settings.lastBackup = Date.now()
    await state.store.setSetting('lastBackup', state.settings.lastBackup)
  } catch (e) {
    out.replaceChildren(h('div', { class: 'err' }, 'バックアップに失敗しました: ' + (e.message || e) + '（メモリ不足の場合は最大サイズを小さくしてください）'))
  }
  state.busy = false
}

async function saveFile(file) {
  // Share sheet → 「ファイルに保存」 is the most reliable path on iOS (also in standalone mode).
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return } catch (e) { if (e?.name === 'AbortError') return }
  }
  const url = URL.createObjectURL(file)
  const a = h('a', { href: url, download: file.name })
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}

async function runRestore(files, out, input) {
  if (!files.length || state.busy) return
  if (!await confirmBox(`${files.length} ファイルから復元します。よろしいですか？`)) { input.value = ''; return }
  state.busy = true
  out.replaceChildren(h('div', { class: 'log-line' }, '読み込み中…'))
  try {
    const bufs = []
    for (const f of files) bufs.push(await f.arrayBuffer())
    const r = await restoreBackup(state.store, bufs, { onProgress: (n, t) => { out.firstChild.textContent = `復元中… ${n}/${t}` } })
    put(out, h('div', { class: 'log-sum' }, `復元しました: 曲 ${r.tracks} / 既存のためスキップ ${r.skipped} / プレイリスト ${r.playlists} / お気に入り ${r.favorites}`),
      r.missingAudio ? h('div', { class: 'warn' }, `${r.missingAudio} 曲は音声がバックアップに含まれていません（.osz を再インポートしてください）`) : null,
      r.errors.map(e => h('div', { class: 'warn' }, e)))
    state.settings = await state.store.settings()
    await reload()
  } catch (e) {
    out.replaceChildren(h('div', { class: 'err' }, '復元に失敗しました: ' + (e.message || e)))
  }
  input.value = ''
  state.busy = false
}

// ---------------------------------------------------------------- mini & full player
function renderMini() {
  const p = state.player, t = p?.track, el = $('#mini')
  if (!el) return
  document.body.classList.toggle('has-mini', !!t)
  if (!t) { el.replaceChildren(); return }
  el.replaceChildren(h('div', { class: 'mini', role: 'button', 'aria-label': '再生画面を開く', onclick: e => { if (!e.target.closest('button')) openFull() } },
    coverEl(t, 'cover'),
    h('div', { class: 'row-text' }, h('div', { class: 'row-title' }, name(t)), h('div', { class: 'row-sub' }, p.error ? h('span', { class: 'err' }, p.error) : artistOf(t))),
    h('button', { class: 'mini-btn', 'aria-label': p.playing ? '一時停止' : '再生', html: p.playing ? icons.pause : icons.play, onclick: () => p.toggle() }),
    h('button', { class: 'mini-btn', 'aria-label': '次の曲', html: icons.next, onclick: () => p.next() }),
    h('div', { class: 'mini-progress' }, h('i', { id: 'mini-bar' }))))
  updateTime()
}

async function coverForSession() {
  const t = state.player.track
  if (!t) return
  const url = t.hasCover ? await state.covers.url(t.id) : null
  state.player.updateMediaSession(url)
}

function openFull() {
  state.playerOpen = true
  const el = $('#full')
  el.classList.add('open'); el.setAttribute('aria-hidden', 'false')
  renderFull()
}
function closeFull() {
  state.playerOpen = false
  const el = $('#full')
  el.classList.remove('open'); el.setAttribute('aria-hidden', 'true')
}

let seeking = false
function renderFull() {
  const p = state.player, t = p.track, el = $('#full')
  if (!t) { closeFull(); return }
  const fav = state.favorites.has(t.id)
  const rateBtn = (rate, label, pitch) => h('button', {
    class: 'chip' + (Math.abs(p.rate - rate) < 0.001 && (pitch === undefined || p.preservePitch === pitch) ? ' on' : ''),
    onclick: () => { if (pitch !== undefined) p.setPreservePitch(pitch); p.setRate(rate) } }, label)
  const repeatIcon = p.queue.repeat === 'one' ? icons.repeatOne : icons.repeat
  put(el,
    h('div', { class: 'full-bg' }, coverEl(t, 'blur')),
    h('div', { class: 'full-inner' },
      h('div', { class: 'full-top' },
        h('button', { class: 'round', 'aria-label': '閉じる', html: icons.down, onclick: closeFull }),
        h('span', { class: 'muted small' }, `${p.queue.index + 1} / ${p.queue.length}`),
        h('button', { class: 'round', 'aria-label': 'その他', html: icons.more, onclick: () => trackMenu(t) })),
      coverEl(t, 'cover art'),
      h('div', { class: 'full-meta' },
        h('div', {}, h('div', { class: 'full-title' }, name(t)), h('div', { class: 'full-artist' }, artistOf(t)),
          h('div', { class: 'badges' }, t.bpm && h('span', { class: 'badge' }, `${Math.round(t.bpm * p.rate)} BPM`), (t.charts?.length > 0) && h('span', { class: 'badge' }, `${t.charts.length} 難易度`), t.creator && h('span', { class: 'badge' }, 'by ' + t.creator))),
        h('button', { class: 'round heart' + (fav ? ' on' : ''), 'aria-label': 'お気に入り', html: fav ? icons.heartFill : icons.heart, onclick: () => toggleFav(t.id) })),
      p.error && h('div', { class: 'err center' }, p.error),
      h('div', { class: 'seek' },
        h('input', { type: 'range', id: 'seek', min: 0, max: 1000, step: 1, value: 0, 'aria-label': '再生位置',
          oninput: e => { seeking = true; $('#t-cur').textContent = formatTime(e.target.value / 1000 * p.duration) },
          onchange: e => { seeking = false; p.seek(e.target.value / 1000 * p.duration) } }),
        h('div', { class: 'times' }, h('span', { id: 't-cur' }, '0:00'), h('span', { id: 't-dur' }, formatTime(p.duration)))),
      h('div', { class: 'controls' },
        h('button', { class: 'ctl small' + (p.queue.shuffle ? ' on' : ''), 'aria-label': 'シャッフル', 'aria-pressed': String(p.queue.shuffle), html: icons.shuffle,
          onclick: () => { p.queue.setShuffle(!p.queue.shuffle); state.store.setSetting('shuffle', p.queue.shuffle); p.saveState(); renderFull() } }),
        h('button', { class: 'ctl', 'aria-label': '前の曲', html: icons.prev, onclick: () => p.prev() }),
        h('button', { class: 'ctl play', 'aria-label': p.playing ? '一時停止' : '再生', html: p.playing ? icons.pause : icons.play, onclick: () => p.toggle() }),
        h('button', { class: 'ctl', 'aria-label': '次の曲', html: icons.next, onclick: () => p.next() }),
        h('button', { class: 'ctl small' + (p.queue.repeat !== 'off' ? ' on' : ''), 'aria-label': 'リピート: ' + { off: 'オフ', all: '全曲', one: '1曲' }[p.queue.repeat], html: repeatIcon,
          onclick: () => { const r = p.queue.cycleRepeat(); state.store.setSetting('repeat', r); p.saveState(); toast('リピート: ' + { off: 'オフ', all: '全曲', one: '1曲' }[r]); renderFull() } })),
      h('div', { class: 'speed' },
        h('div', { class: 'chips' }, rateBtn(0.75, 'HT 0.75×', true), rateBtn(1, '1.0×'), rateBtn(1.5, 'DT 1.5×', true), rateBtn(1.5, 'NC 1.5×', false)),
        h('label', { class: 'slider-row' }, h('span', {}, '速度'),
          h('input', { type: 'range', min: 50, max: 200, step: 5, value: Math.round(p.rate * 100), 'aria-label': '再生速度', oninput: e => { p.setRate(e.target.value / 100); e.target.nextSibling.textContent = p.rate.toFixed(2) + '×' } }),
          h('b', {}, p.rate.toFixed(2) + '×')),
        h('label', { class: 'switch inline' }, h('span', {}, '音程を保つ'), h('input', { type: 'checkbox', checked: p.preservePitch, onchange: e => p.setPreservePitch(e.target.checked) }))),
      volumeRow(p)))
  updateTime()
}

function volumeRow(p) {
  if (p.volumeReadOnly && !p.webAudio) {
    return h('div', { class: 'slider-row note' }, icon('volume'), h('span', { class: 'muted small' }, '音量は本体のボタンで調整してください（設定でアプリ内音量に切替可）'))
  }
  return h('label', { class: 'slider-row' }, icon('volume'),
    h('input', { type: 'range', min: 0, max: 100, value: Math.round(p.volume * 100), 'aria-label': '音量', oninput: e => p.setVolume(e.target.value / 100) }))
}

function updateTime() {
  const p = state.player
  if (!p) return
  const d = p.duration, c = p.currentTime
  const bar = document.getElementById('mini-bar')
  if (bar) bar.style.width = d ? (c / d * 100) + '%' : '0'
  if (!state.playerOpen) return
  const seek = document.getElementById('seek')
  if (seek && !seeking) seek.value = d ? Math.round(c / d * 1000) : 0
  const cur = document.getElementById('t-cur'); if (cur && !seeking) cur.textContent = formatTime(c)
  const dur = document.getElementById('t-dur'); if (dur) dur.textContent = formatTime(d)
}

// Re-enable Web Audio volume on the first gesture if the user opted in.
document.addEventListener('pointerdown', function once() {
  if (state.settings.webAudioVolume && state.player?.volumeReadOnly) state.player.enableWebAudio()
  document.removeEventListener('pointerdown', once)
}, { passive: true })

boot()
