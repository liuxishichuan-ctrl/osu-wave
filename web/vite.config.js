import { defineConfig } from 'vite'
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { execSync } from 'node:child_process'

// GitHub Pages serves a project repo at /<repo>/. BASE_PATH can override it
// (the workflow derives it from the repository name).
const base = process.env.BASE_PATH || '/osu-wave/'
const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)))
let rev = ''
try { rev = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch {}
const version = pkg.version + (rev ? '+' + rev : '')

function walk(dir, root = dir) {
  return readdirSync(dir).flatMap(f => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? walk(p, root) : [relative(root, p).split('\\').join('/')]
  })
}

/** Emit sw.js with the exact list of built files so the whole app works offline. */
function serviceWorker() {
  let outDir
  return {
    name: 'osuwave-sw',
    apply: 'build',
    configResolved(c) { outDir = c.build.outDir },
    closeBundle() {
      const files = walk(outDir).filter(f => f !== 'sw.js' && !f.endsWith('.map') && f !== '404.html')
      const precache = ['', ...files.filter(f => f !== 'index.html'), 'index.html']
      const src = readFileSync(new URL('./sw-template.js', import.meta.url), 'utf8')
        .replace('const VERSION = __VERSION__', () => 'const VERSION = ' + JSON.stringify(version + '-' + Date.now().toString(36)))
        .replace('const PRECACHE = __PRECACHE__', () => 'const PRECACHE = ' + JSON.stringify(precache))
      writeFileSync(join(outDir, 'sw.js'), src)
    }
  }
}

export default defineConfig({
  base,
  define: { 'import.meta.env.VITE_APP_VERSION': JSON.stringify(version) },
  build: { outDir: 'dist', target: ['safari15', 'es2020'], assetsInlineLimit: 0, sourcemap: false },
  plugins: [serviceWorker()]
})
