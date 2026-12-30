// Static gate for the public artifact, run after building the parser and generating metadata.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { files, source } from './stage.mjs'
const read = name => readFileSync(source(name), 'utf8')
const css = read('styles.css')
const html = read('index.html')
const design = read('../DESIGN.md').split('---')[1]
const tokens = Object.fromEntries([...design.matchAll(/^  (--[\w-]+): (.+)$/gm)].map(([,k,v]) => [k, JSON.parse(v)]))
const root = css.match(/:root\s*\{([^}]+)\}/)[1]
assert.deepEqual(tokens, Object.fromEntries([...root.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([,k,v]) => [k,v.trim()])))
assert.doesNotMatch(css.replace(/(?:^:root|^\[data-theme[^\]]+\])[^{}]*\{[^}]*\}/gm,''), /#[0-9a-f]{3,8}\b/i)
assert.doesNotMatch(css, /100v[wh]|transition:\s*all\b|@import/i)
// Obsidian ends, white paper between them, one licensed font pair and no shaders.
assert.equal(html.match(/\sdata-hero[\s>]/g).length, 1)
assert.equal(html.match(/\sdata-paper[\s>]/g).length, 1)
assert.equal((html.match(/\sdata-beat[\s=>]/g) ?? []).length, 1, 'Expected one data-beat')
const factsList = html.match(/<ul\b[^>]*\bid="facts"[^>]*>([\s\S]*?)<\/ul>/)?.[1] ?? ''
assert.equal((factsList.match(/<li\b/g) ?? []).length, 4, 'Expected four items in #facts')
assert.match(html, /id="footer-stage"/)
assert.deepEqual(files.filter(name => name.endsWith('.woff2')).sort(), ['fonts/FragmentMono-latin.woff2', 'fonts/InstrumentSans-wdth-wght-latin.woff2'])
for (const name of files.filter(name => name.endsWith('.woff2'))) assert(css.includes(`url("./${name}")`), name)
assert(!files.concat(readdirSync(source('.'))).some(name => name.includes('shader')), 'Shader file left behind')
const pin = /[0-9a-f]{40}/g
assert.deepEqual([...new Set(html.match(pin))], [...new Set(read('../README.md').match(pin))], 'Install lines name another commit')
const base = 'https://phil8-li.github.io/open-answer-markdown/'
let bytes = 0
for (const file of files) {
  bytes += statSync(source(file)).size
  if (/\.(woff2|jpg|ico)$/.test(file)) continue
  const raw = read(file)
  assert.doesNotMatch(raw, /(?:\/home\/|\/Users\/|file:\/\/|localhost:|127\.0\.0\.1|@users\.noreply|phils-[\w-]+|\bgo\/|\w+\.corp\.|BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[\w]{30,})/i, file)
  if (!file.endsWith('.html')) continue
  const ids = [...raw.matchAll(/\sid="([^"]+)"/g)].map(m => m[1])
  assert.equal(ids.length, new Set(ids).size, 'Duplicate id')
  for (const element of ['title','main','h1']) assert.equal(raw.match(new RegExp(`<${element}\\b`,'g')).length, 1)
  assert.match(raw, /rel="canonical"/)
  assert.equal(raw.match(/rel="preload"[^>]*as="font"/g).length, 2)
  assert.doesNotMatch(raw, /<(div|span) [^>]*aria-label=/)
  let prev = 0
  for (const [,level] of raw.matchAll(/<h([1-6])\b/g)) {
    assert(+level <= prev + 1, `Skipped heading level in ${file}`)
    prev = +level
  }
  for (const [,attr,href] of raw.matchAll(/\s(href|src)="([^"]+)"/g)) {
    const url = new URL(href, base + file)
    if (url.origin !== new URL(base).origin) {
      assert(attr === 'href' && ['https://github.com', 'https://www.haoyangli.com'].includes(url.origin), href)
      continue
    }
    if (!url.href.startsWith(base)) {
      assert(attr === 'href' && href.startsWith('https://phil8-li.github.io/'), href)
      continue
    }
    const name = url.pathname.slice(new URL(base).pathname.length).replace(/(^|\/)$/, '$1index.html')
    assert(files.includes(name), `Missing ${name}`)
    if (url.hash) assert(read(name).includes(`id="${url.hash.slice(1)}"`), href)
  }
}
assert(bytes < 700 * 1024, 'Pages build exceeds 700 KiB')
assert.deepEqual(JSON.parse(read('../package.json')).files, ['dist', '!dist/answer-engine.d.ts', '!dist/answer-shape.d.ts', 'schema'])
const jpg = readFileSync(source('og.jpg'))
const frame = jpg.indexOf(Buffer.from([255, 192]))
assert(frame >= 0 && jpg.readUInt16BE(frame+5) === 630 && jpg.readUInt16BE(frame+7) === 1200, 'Expected baseline 1200×630 JPEG')
console.log(`Static checks passed · ${files.length} files · ${bytes} bytes · ${Object.keys(tokens).length} design tokens`)
