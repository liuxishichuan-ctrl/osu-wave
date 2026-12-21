// Audio playback on a single <audio> element.
// iOS Safari notes:
//  * The element is "unlocked" by playing it once inside a user gesture; later
//    play() calls (next track, lock-screen controls) are then allowed.
//  * HTMLMediaElement.volume is read-only on iOS (always 1). We detect that and
//    optionally route through Web Audio (GainNode) when the user opts in.
//  * playbackRate + preservesPitch gives DT/HT (pitch kept) and NC/DC (pitch changes).
import { Queue } from './lib/queue.js'

const SILENT_WAV = () => {
  const b = new Uint8Array(44 + 200)
  const v = new DataView(b.buffer)
  const str = (o, s) => [...s].forEach((c, i) => b[o + i] = c.charCodeAt(0))
  str(0, 'RIFF'); v.setUint32(4, 236, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true)
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, 8000, true); v.setUint32(28, 8000, true)
  v.setUint16(32, 1, true); v.setUint16(34, 8, true); str(36, 'data'); v.setUint32(40, 200, true)
  b.fill(128, 44)
  return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }))
}

export function volumeIsReadOnly() {
  try { const a = new Audio(); a.volume = 0.5; return a.volume !== 0.5 } catch { return true }
}

export class Player extends EventTarget {
  constructor(store) {
    super()
    this.store = store
    this.audio = document.createElement('audio')
    this.audio.preload = 'auto'
    this.audio.setAttribute('playsinline', '')
    this.audio.setAttribute('webkit-playsinline', '')
    document.body.append(this.audio)
    this.queue = new Queue()
    this.track = null
    this.url = null
    this.unlocked = false
    this.rate = 1
    this.preservePitch = true
    this.volume = 1
    this.volumeReadOnly = volumeIsReadOnly()
    this.webAudio = false
    this.gain = null
    this.error = null
    this.tracks = new Map()
    this.countedId = null
    const a = this.audio
    a.addEventListener('ended', () => this.onEnded())
    a.addEventListener('loadedmetadata', () => this.onMetadata())
    a.addEventListener('error', () => this.onError())
    for (const ev of ['play', 'pause', 'playing', 'waiting', 'ratechange', 'volumechange']) a.addEventListener(ev, () => this.emit())
    a.addEventListener('timeupdate', () => { this.emit('time'); this.updatePosition() })
    a.addEventListener('playing', () => this.countPlay())
    this.setupMediaSession()
    // Persist state when the page is hidden (app switch, lock, close).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.saveState()
      else this.emit() // re-sync UI after returning from background
    })
    window.addEventListener('pagehide', () => this.saveState())
    setInterval(() => { if (!a.paused) this.saveState() }, 10000)
  }

  emit(type = 'change') { this.dispatchEvent(new Event(type)) }

  get playing() { return !this.audio.paused && !this.audio.ended }
  get currentTime() { return this.audio.currentTime || 0 }
  get duration() { return Number.isFinite(this.audio.duration) ? this.audio.duration : (this.track?.duration || 0) }

  setLibrary(tracks) {
    this.tracks = new Map(tracks.map(t => [t.id, t]))
    for (const id of [...this.queue.source]) if (!this.tracks.has(id)) this.queue.remove(id)
  }

  /** Call synchronously from a user gesture (pointerdown/click). */
  unlock() {
    if (this.unlocked) return
    this.unlocked = true
    if (this.audio.src) return
    const url = SILENT_WAV()
    this.audio.src = url
    const p = this.audio.play()
    p?.then(() => { if (this.audio.src === url) this.audio.pause() }).catch(() => { this.unlocked = false })
  }

  async playList(ids, startId, { autoplay = true } = {}) {
    this.queue.set(ids, startId ?? ids[0])
    await this.load(this.queue.current, { autoplay })
  }

  async load(id, { autoplay = true, position = 0 } = {}) {
    if (!id) return
    const track = this.tracks.get(id) || await this.store.get('tracks', id)
    if (!track) { this.error = '曲が見つかりません'; this.emit(); return }
    const rec = await this.store.audio(id)
    if (!rec) { this.error = '音声データがありません（データ破損の可能性）'; this.emit(); return }
    this.error = null
    const blob = new Blob([rec.data], { type: rec.type || track.audioType })
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = URL.createObjectURL(blob)
    this.track = track
    this.countedId = null
    const a = this.audio
    a.src = this.url
    this.applyRate()
    if (position > 0) {
      const seek = () => { try { a.currentTime = Math.min(position, (a.duration || position) - 0.5) } catch {} }
      a.addEventListener('loadedmetadata', seek, { once: true })
    }
    a.load()
    this.applyRate()
    this.updateMediaSession()
    this.emit('track')
    this.emit()
    if (autoplay) await this.play()
    this.saveState()
  }

  async play() {
    if (!this.audio.src && this.queue.current) return this.load(this.queue.current)
    try {
      if (this.ctx?.state === 'suspended') await this.ctx.resume()
      await this.audio.play()
      this.error = null
    } catch (e) {
      if (e?.name === 'NotAllowedError') this.error = '再生ボタンをタップして再生してください'
      else if (e?.name === 'NotSupportedError') this.error = 'この音声形式はこの端末で再生できません'
      else this.error = '再生できません: ' + (e?.message || e)
    }
    this.emit()
  }

  pause() { this.audio.pause() }
  toggle() { this.playing ? this.pause() : this.play() }

  seek(sec) {
    if (!Number.isFinite(sec)) return
    try { this.audio.currentTime = Math.max(0, Math.min(sec, this.duration || sec)) } catch {}
    this.updatePosition()
  }

  async next() { const id = this.queue.next(true); if (id) await this.load(id, { autoplay: true }) }
  async prev() {
    if (this.currentTime > 3) { this.seek(0); return }
    const id = this.queue.prev(); if (id) await this.load(id, { autoplay: true })
  }

  async onEnded() {
    const id = this.queue.afterEnded()
    if (id === null) { this.seek(0); this.emit(); return }
    await this.load(id, { autoplay: true })
  }

  onMetadata() {
    const d = this.audio.duration
    if (this.track && Number.isFinite(d) && Math.abs((this.track.duration || 0) - d) > 0.5) {
      this.track.duration = d
      this.store.updateTrack(this.track.id, { duration: d }).catch(() => {})
      this.emit('library')
    }
    this.applyRate()
    this.updatePosition()
    this.emit()
  }

  onError() {
    if (!this.track) return
    const code = this.audio.error?.code
    this.error = code === 4 ? `この形式（${this.track.audioType}）はこの端末で再生できません` : '音声の読み込みに失敗しました'
    this.emit()
  }

  async countPlay() {
    const t = this.track
    if (!t || this.countedId === t.id) return
    this.countedId = t.id
    t.playCount = (t.playCount || 0) + 1
    t.lastPlayed = Date.now()
    try {
      await this.store.updateTrack(t.id, { playCount: t.playCount, lastPlayed: t.lastPlayed })
      await this.store.addHistory(t.id)
    } catch {}
    this.emit('library')
  }

  setRate(rate) {
    this.rate = Math.min(2, Math.max(0.5, Math.round(rate * 100) / 100))
    this.applyRate(); this.store.setSetting('rate', this.rate); this.emit()
  }
  setPreservePitch(on) {
    this.preservePitch = !!on
    this.applyRate(); this.store.setSetting('preservePitch', this.preservePitch); this.emit()
  }
  applyRate() {
    const a = this.audio
    a.preservesPitch = this.preservePitch
    a.webkitPreservesPitch = this.preservePitch
    a.mozPreservesPitch = this.preservePitch
    a.defaultPlaybackRate = this.rate
    a.playbackRate = this.rate
    this.updatePosition()
  }

  setVolume(v) {
    this.volume = Math.min(1, Math.max(0, v))
    if (this.gain) this.gain.gain.value = this.volume
    else this.audio.volume = this.volume
    this.store.setSetting('volume', this.volume)
    this.emit()
  }

  /** Route through Web Audio so volume works on iOS. Must be called from a gesture. */
  enableWebAudio() {
    if (this.gain) return true
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext
      this.ctx = new Ctx()
      const src = this.ctx.createMediaElementSource(this.audio)
      this.gain = this.ctx.createGain()
      this.gain.gain.value = this.volume
      src.connect(this.gain).connect(this.ctx.destination)
      this.ctx.resume?.()
      this.webAudio = true
      return true
    } catch { return false }
  }

  setupMediaSession() {
    const ms = navigator.mediaSession
    if (!ms) return
    const set = (a, fn) => { try { ms.setActionHandler(a, fn) } catch {} }
    set('play', () => this.play())
    set('pause', () => this.pause())
    set('previoustrack', () => this.prev())
    set('nexttrack', () => this.next())
    set('seekto', d => this.seek(d.seekTime))
    set('seekbackward', d => this.seek(this.currentTime - (d.seekOffset || 10)))
    set('seekforward', d => this.seek(this.currentTime + (d.seekOffset || 10)))
  }

  updateMediaSession(coverUrl) {
    const ms = navigator.mediaSession
    if (!ms || !this.track || typeof MediaMetadata === 'undefined') return
    const t = this.track
    try {
      ms.metadata = new MediaMetadata({
        title: t.titleUnicode || t.title,
        artist: t.artistUnicode || t.artist,
        album: 'osu!wave',
        artwork: coverUrl ? [{ src: coverUrl, sizes: '640x640', type: 'image/jpeg' }] : []
      })
    } catch {}
  }

  updatePosition() {
    const ms = navigator.mediaSession
    const d = this.audio.duration
    if (!ms?.setPositionState || !Number.isFinite(d) || d <= 0) return
    try { ms.setPositionState({ duration: d, position: Math.min(this.audio.currentTime, d), playbackRate: this.audio.playbackRate || 1 }) } catch {}
  }

  saveState() {
    if (!this.track) return
    this.store.setSetting('session', { queue: this.queue.toJSON(), position: this.currentTime, trackId: this.track.id }).catch(() => {})
  }

  async restore(session) {
    if (!session?.trackId || !this.tracks.has(session.trackId)) return
    this.queue = Queue.from(session.queue)
    if (this.queue.current !== session.trackId) this.queue.set(this.queue.source.length ? this.queue.source : [session.trackId], session.trackId)
    await this.load(session.trackId, { autoplay: false, position: session.position || 0 })
  }
}
