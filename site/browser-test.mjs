// Optional end-to-end checks using a caller-provided Playwright installation.
import assert from 'node:assert/strict'
import { startServer } from './serve.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startServer({ root: process.argv[2] || '.site', port: 0, subpath: '/open-answer-markdown/' })
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const options = { reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }
  const page = await browser.newPage(options)
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(server.url)
  await page.waitForSelector('html.live')
  const read = selector => page.locator(selector).textContent()
  const click = selector => page.locator(selector).click()
  const scrub = (selector, n) => page.locator(selector).evaluate((range, value) => {
    range.value = value ?? range.max
    range.dispatchEvent(new Event('input'))
  }, n)
  const slider = '#lab input[type=range]'
  const preset = index => page.selectOption('#preset', { index })
  assert.equal(await page.locator('figure svg').count(), 3)
  await click('#preview .play')
  await page.waitForFunction(() => +document.querySelector('#preview input').value > 1)
  await click('#preview .play')
  assert.equal(await read('#preview .play'), 'Stream')
  await scrub('#preview input')
  await click('#edit')
  assert.match(await read('#stats'), /1 invalidation$/)
  assert.match(await read('#panel .heading'), /^Revised:/)
  await click('#ast')
  await page.check('#ranges')
  const heading = JSON.parse(await read('#panel pre'))[0]
  assert(heading.utf8.endByte > heading.utf16.endOffset)
  await page.locator('#ast').press('ArrowRight')
  await scrub(slider, 1)
  await scrub(slider)
  for (const op of ['append', 'replace', 'truncate']) assert((await read('#panel pre')).includes(op))
  await click('#view')
  const marks = await page.evaluate(() => {
    const slider = document.querySelector('#lab input[type=range]')
    const healed = new Set()
    for (let n = 1; n <= +slider.max; n++) {
      slider.value = n
      slider.dispatchEvent(new Event('input'))
      const raw = document.querySelector('#lab .source').textContent
      const parsed = document.querySelector('#panel .rendered')
      if (/\*\*[^*]+$/.test(raw) && parsed.querySelector('strong')) healed.add('bold')
      if (/\*S[^*]+$/.test(raw) && parsed.querySelector('em')) healed.add('italic')
      if (/`lo[^`]+$/.test(raw) && parsed.querySelector('code')) healed.add('code')
      if (/\[the guide\]\(https:[^)]*$/.test(raw) && parsed.textContent.endsWith('the guide')) healed.add('link')
    }
    return [...healed]
  })
  assert.deepEqual(marks, ['bold','italic','code','link'])
  await preset(1)
  assert.match(await read('#lab .transport output'), /^(\d+) \/ \1$/)
  assert.equal(await read('#panel output'), '')
  await click('.choices button:first-child')
  assert.match(await read('#panel output'), /Compare May/)
  await preset(2)
  assert.match(await read('#panel .refs'), /doc-loans/)
  assert.doesNotMatch(await read('#panel .refs'), /person-editor/)
  await preset(3)
  assert.match(await read('#panel blockquote'), /Compare/)
  await click('#run')
  assert.match(await read('#timings'), /ms.*ms/s)
  console.log('Local timing:', await page.innerText('#timings'))
  await click('[value=host]')
  assert.doesNotMatch(await read('#answer'), /person-editor/)
  await click('[value=settled]')
  assert.match(await read('#answer'), /\*\*new high/)
  await click('#custom')
  assert.match(await read('#answer pre'), /Compare/)
  await scrub('#speed', 16)
  assert.equal(await read('#rate'), '16/s')
  await click('#replay')
  await page.waitForFunction(() => document.querySelector('#replay').textContent === 'Stream')
  const ratios = await page.evaluate(() => {
    const root = document.documentElement
    const luma = hex => hex.trim().slice(1).match(/../g).map(n => parseInt(n,16) / 255)
      .map(n => n <= .04045 ? n / 12.92 : ((n + .055) / 1.055)**2.4)
      .reduce((sum,n,i) => sum + n * [.2126,.7152,.0722][i], 0) + .05
    const results = []
    for (const theme of ['light','dark']) {
      if (root.dataset.theme !== theme) document.querySelector('#theme-toggle').click()
      for (const ink of document.querySelectorAll('[name=ink]')) {
        ink.click()
        const get = key => luma(getComputedStyle(root).getPropertyValue('--' + key))
        const ratio = (a,b) => Math.max(get(a)/get(b),get(b)/get(a))
        results.push({theme, ink: ink.value, text: Math.min(ratio('text-2','bg'), ratio('accent-text','surface'),ratio('accent-text','bg'),ratio('accent-on','accent-fill')),
          track: Math.min(ratio('text','bg'),ratio('accent-fill','bg'),ratio('accent','surface'))})
      }
    }
    return results
  })
  console.table(ratios)
  assert(ratios.every(r => r.track >= 3 && r.text >= 4.5))
  const staticPage = await browser.newPage({ ...options, javaScriptEnabled: false })
  await staticPage.goto(server.url)
  assert(await staticPage.locator('noscript a').first().isVisible())
  for (const selector of ['h1', '.facts', '.paths', '.ways', '.cols', 'script[type="application/ld+json"]']) {
    assert.equal(await read(selector), await staticPage.textContent(selector))
  }
  const retry = await browser.newPage(options)
  await retry.route('**/dist/index.js', route => route.abort(), { times: 1 })
  await retry.goto(server.url)
  await retry.click('#failure button')
  await retry.waitForSelector('html.live')
  assert.deepEqual(errors, [])
  console.log('Browser demos, ranges, patches, healing, controls, contrast, no-JS parity and retry passed')
} finally {
  await browser.close()
  await server.close()
}
