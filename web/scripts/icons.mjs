// Render PWA icons from the project logo (src/assets/wave.svg, MIT).
import { Resvg } from '@resvg/resvg-js'
import { readFileSync, writeFileSync } from 'node:fs'
const svg = readFileSync('public/icons/icon.svg', 'utf8')
const inner = svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
const render = (size, pad, bg) => {
  const s = 256 / (1 - pad * 2), off = (s - 256) / 2
  const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${-off} ${-off} ${s} ${s}">${bg ? `<rect x="${-off}" y="${-off}" width="${s}" height="${s}" fill="${bg}"/>` : ''}${inner}</svg>`
  return new Resvg(doc, { fitTo: { mode: 'width', value: size } }).render().asPng()
}
writeFileSync('public/icons/apple-touch-icon.png', render(180, 0.08, '#121214'))
writeFileSync('public/icons/icon-192.png', render(192, 0.04, '#121214'))
writeFileSync('public/icons/icon-512.png', render(512, 0.04, '#121214'))
writeFileSync('public/icons/maskable-512.png', render(512, 0.16, '#121214'))
