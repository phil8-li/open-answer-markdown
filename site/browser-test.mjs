// Optional end-to-end checks using a caller-provided Playwright installation.
import assert from 'node:assert/strict'
import { startServer } from './serve.mjs'
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const server = await startServer({ root: process.argv[2] || '.site', port: 0, subpath: '/open-answer-markdown/' })
const browser = await chromium.launch(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {})
try {
  const errors = []
  const open = async (options, prepare) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, ...options })
    page.setDefaultTimeout(5000)
    await prepare?.(page)
    await page.goto(server.url)
    return page
  }
  const live = async options => {
    const page = await open(options, page => {
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', message => message.type() === 'error' && errors.push(message.text()))
    })
    await page.waitForSelector('html.live')
    return page
  }

  for (const options of [{ reducedMotion: 'reduce' }, { viewport: { width: 390, height: 844 } }, { viewport: { width: 320, height: 640 } }]) {
    const page = await live(options)
    const read = selector => page.locator(selector).textContent()

    // The hero starts with an unfinished Markdown link stopping short of ).
    assert.equal(await page.locator('#hero-run').isEnabled(), true)
    assert.equal(await read('#hero-status'), '1 of 2 chunks · plain text')
    assert.equal(await read('#hero-output'), 'the setup guide')
    assert.equal(await page.locator('#hero-output a').count(), 0)
    assert.equal(await read('#hero-paren'), '')

    // Adding the closing parenthesis feeds it to the real parser and turns the label into a link.
    await page.click('#hero-run')
    assert.equal(await read('#hero-paren'), ')')
    assert.equal(await read('#hero-status'), '2 of 2 chunks · working link')
    assert.equal(await page.locator('#hero-output a').count(), 1)
    assert.equal(await page.locator('#hero-output a').getAttribute('href'), 'https://phil8-li.github.io/open-answer-markdown/setup.md')
    assert.equal(await read('#hero-run'), 'Start again')

    await page.click('#hero-run')
    assert.equal(await read('#hero-paren'), '')
    assert.equal(await page.locator('#hero-output a').count(), 0)
    assert.equal(await read('#hero-status'), '1 of 2 chunks · plain text')

    // The demo opens on the growing table at chunk 4 of 6.
    assert.equal(await page.locator('#demo [data-value=table]').getAttribute('aria-pressed'), 'true')
    assert.equal(await read('#demo-count'), 'Chunk 4 of 6')

    // The demo names the key, type and final mark that the parser returns.
    const state = async (name, n) => {
      await page.click(`#demo [data-value=${name}]`)
      await page.locator('#demo-range').fill(String(n))
      return [await read('#demo-key'), await read('#demo-type'), await read('#demo-final')]
    }
    assert.deepEqual(await state('link', 3), ['0', 'p', 'no'])
    assert.equal(await page.locator('#demo-sheet a').count(), 0)
    assert.deepEqual(await state('link', 4), ['0', 'p', 'no'])
    assert.equal(await page.locator('#demo-sheet a').count(), 1)
    assert.deepEqual(await state('table', 1), ['none yet', 'not known', 'no'])
    assert.deepEqual(await state('table', 6), ['0', 'table', 'yes'])
    assert.equal(await page.locator('#demo-sheet tbody tr').count(), 3)
    assert.deepEqual(await state('chart', 4), ['0', 'code', 'no'])
    assert.deepEqual(await state('chart', 5), ['0', 'chart', 'no'])
    assert.deepEqual(await state('chart', 6), ['0', 'chart', 'yes'])
    assert.deepEqual(await state('code', 3), ['18', 'code', 'no'])
    await page.locator('#demo-range').press('ArrowRight')
    assert.equal(await read('#demo-count'), 'Chunk 4 of 6')

    // The last frame holds the finished link line and copies the parser example.
    const footerLine = await read('#footer-line')
    assert(footerLine.includes('[the setup guide](https://phil8-li.github.io/open-answer-markdown/setup.md)'))
    assert.equal(await page.getAttribute('#footer-run', 'data-copy-from'), '#quickstart')
    assert.equal(await page.locator('#footer-run').isEnabled(), true)

    const size = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth])
    assert.equal(size[0], size[1], 'Sideways scroll')
    await page.close()
  }

  // The static page matches the initial parsed state before JavaScript runs.
  const page = await live({ reducedMotion: 'reduce' })
  const still = await open({ javaScriptEnabled: false })
  for (const selector of ['h1', '#hero-source', '#hero-output', '#hero-status', '#demo-source', '#demo-sheet', '.node', '#demo-status', '#footer-line', '#facts']) {
    assert.equal(await still.textContent(selector), await page.textContent(selector), selector)
  }
  assert.equal(await still.getAttribute('#footer-run', 'data-copy-from'), '#quickstart')
  assert.equal(await still.locator('#hero-run').isDisabled(), true)
  assert.equal(await still.locator('#demo-range').isDisabled(), true)

  // Without the parser the page says so and keeps the sample.
  const broken = await open({}, page => page.route('**/dist/index.js', route => route.abort()))
  await broken.waitForFunction(() => /did not load/.test(document.querySelector('#hero-status').textContent))
  assert.equal(await broken.locator('#hero-run').isDisabled(), true)
  assert.equal(await broken.locator('#demo-range').isDisabled(), true)
  assert.deepEqual(errors, [])
  console.log('Hero, demo, last frame, narrow screens, no-JS parity and load failure passed')
} finally {
  await browser.close()
  await server.close()
}
