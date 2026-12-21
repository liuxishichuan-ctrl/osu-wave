// Test fixtures: generate real .osz archives (deflated ZIP) with a WAV tone,
// a PNG background and one or more .osu difficulties.
import { zipSync, strToU8 } from 'fflate'

export function wav({ seconds = 1, freq = 440, rate = 8000 } = {}) {
  const n = Math.floor(seconds * rate)
  const buf = new ArrayBuffer(44 + n * 2)
  const v = new DataView(buf)
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ')
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true)
  str(36, 'data'); v.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(2 * Math.PI * freq * i / rate) * 8000, true)
  return new Uint8Array(buf)
}

// 1x1 pink PNG (tests may pass a real image via extra)
export const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP4/38/AwAJHgN4C8bNXQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0))

export function osu({ title = 'Test Song', titleUnicode = 'テストソング', artist = 'Tester', artistUnicode = 'テスター', version = 'Normal', audio = 'audio.wav', bg = 'bg.png', bpm = 180, setId = 123, mapId = 456 } = {}) {
  return `osu file format v14

[General]
AudioFilename: ${audio}
PreviewTime: 1000
Mode: 0

[Metadata]
Title:${title}
TitleUnicode:${titleUnicode}
Artist:${artist}
ArtistUnicode:${artistUnicode}
Creator:Mapper
Version:${version}
Source:
Tags:test fixture
BeatmapID:${mapId}
BeatmapSetID:${setId}

[Events]
//Background and Video events
0,0,"${bg}",0,0

[TimingPoints]
500,${60000 / bpm},4,2,0,60,1,0
1000,-100,4,2,0,60,0,0
2000,${60000 / (bpm * 1.5)},4,2,0,60,1,0

[HitObjects]
256,192,500,1,0,0:0:0:0:
256,192,900,1,0,0:0:0:0:
`
}

export function osz({ freq = 440, seconds = 1, charts = [{}], extra = {}, audioName = 'audio.wav' } = {}) {
  const files = { [audioName]: wav({ freq, seconds }), 'bg.png': PNG, ...extra }
  for (const [i, c] of charts.entries()) files[`Tester - Test (Mapper) [${c.version || 'Diff' + i}].osu`] = strToU8(osu({ audio: audioName, ...c }))
  return zipSync(files)
}
