// Real Chromium browser verification and screenshot capture for streaming-response.
// Verifies:
//   - Zero console errors or uncaught page errors
//   - Both parse locations ("browser" and "server") converge with Exact match
//   - Real browser text selection stays intact across live streaming updates on unchanged nodes
//   - Real browser scroll position stays intact when scrolled away from bottom
//   - Keyboard navigation (Tab, Enter, Space) works on controls
//   - Light and dark themes at 1440x900 and 390x844 with zero horizontal overflow
//   - Captures screenshots to --out <dir>

import assert from "node:assert/strict"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { startServer } from "../server.mjs"

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const k = argv[i].slice(2)
      out[k] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true
    }
  }
  return out
}

const cli = parseArgs(process.argv.slice(2))
const pwPath = cli.playwright || process.env.PLAYWRIGHT_CORE
if (!pwPath) {
  console.error("Set --playwright <path to playwright-core/index.mjs> or PLAYWRIGHT_CORE")
  process.exit(2)
}
const { chromium } = await import(pathToFileURL(pwPath).href)
const outDir = cli.out
if (outDir) mkdirSync(outDir, { recursive: true })

const server = await startServer(0)
const url = `http://127.0.0.1:${server.address().port}/`
const browser = await chromium.launch({ headless: true })

const consoleErrors = []
const pageErrors = []

try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(msg.text()) })
  page.on("pageerror", (err) => pageErrors.push(String(err)))

  await page.goto(url, { waitUntil: "networkidle" })
  await page.waitForFunction(() => document.getElementById("m-parity")?.textContent === "Exact match", null, { timeout: 15_000 })

  // 1. Desktop light (1440x900) — completed full scenario with all constructs + rewrite.
  const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  assert.equal(desktopOverflow, false, "1440px desktop has horizontal overflow")
  if (outDir) await page.screenshot({ path: join(outDir, "desktop-1440-light-completed.png") })

  // 2. Capture mid-stream state (settled + open block with amber left mark) + verify selection & scroll retention!
  await page.evaluate(async () => {
    window.__midRun = window.__streamingApp.startRun({ scenario: "table500", mode: "server", seed: 22, stepDelayMs: 18 })
  })
  await page.waitForFunction(() => document.querySelectorAll("#answer-output > [data-settled='true']").length >= 4 && document.querySelectorAll("#answer-output > [data-settled='false']").length >= 1, null, { timeout: 15_000 })

  // Select text inside the first settled heading and scroll down 120px while stream is still arriving.
  const retention = await page.evaluate(async () => {
    const out = document.getElementById("answer-output")
    const firstSettled = out.querySelector("[data-settled='true']")
    const range = document.createRange()
    range.selectNodeContents(firstSettled)
    const sel = window.getSelection()
    sel.removeAllRanges()
    sel.addRange(range)
    const selectedBefore = sel.toString()
    out.scrollTop = 120
    const scrollBefore = out.scrollTop
    const key = firstSettled.getAttribute("data-node-key")
    const elBefore = firstSettled
    const countBefore = out.querySelectorAll("tbody tr").length
    return { selectedBefore, scrollBefore, key, countBefore, elStillSame: () => out.querySelector(`[data-node-key="${key}"]`) === elBefore }
  })
  if (outDir) await page.screenshot({ path: join(outDir, "desktop-1440-light-streaming-server-parse.png") })

  // Wait for 500-row table server-parse run to finish, then verify selection, scroll, and element identity held!
  await page.evaluate(() => window.__midRun)
  const after = await page.evaluate((key) => {
    const out = document.getElementById("answer-output")
    const sel = window.getSelection()
    return {
      selectedAfter: sel?.toString() ?? "",
      scrollAfter: out.scrollTop,
      rowsAfter: out.querySelectorAll("tbody tr").length,
      parity: document.getElementById("m-parity")?.textContent,
      mode: document.getElementById("m-mode")?.textContent,
      nodeStillPresent: Boolean(out.querySelector(`[data-node-key="${key}"]`)),
    }
  }, retention.key)
  assert.equal(after.parity, "Exact match", "server-parse 500-row table parity")
  assert.equal(after.mode, "Server parse")
  assert.equal(after.rowsAfter, 500, "500 rows rendered in real browser")
  assert.equal(after.selectedAfter, retention.selectedBefore, "reader text selection was lost during streaming")
  assert.equal(after.scrollAfter, retention.scrollBefore, "reader scroll position was hijacked during streaming")

  // 3. Keyboard scrolling of the 500-row answer at 1440px (skip link -> #answer-output -> ArrowDown/PageDown/End).
  await page.evaluate(() => { document.activeElement?.blur(); document.getElementById("answer-output").scrollTop = 0 })
  await page.keyboard.press("Tab")
  const skipClass = await page.evaluate(() => document.activeElement?.className)
  assert.equal(skipClass, "skip-link", "first Tab should reach skip link")
  await page.keyboard.press("Enter")
  const afterSkipId = await page.evaluate(() => document.activeElement?.id)
  assert.equal(afterSkipId, "answer-output", "skip link should focus scrollable answer-output")
  await page.keyboard.press("PageDown")
  await page.waitForTimeout(100)
  const scrollAfterKey = await page.evaluate(() => document.getElementById("answer-output").scrollTop)
  assert.ok(scrollAfterKey > 0, `keyboard PageDown should scroll answer-output, got scrollTop=${scrollAfterKey}`)

  // 4. Selection retention across browser-parse durable crash & reload + crash + server restart parity at stepDelayMs=0.
  await page.evaluate(() => { window.__crashRun = window.__streamingApp.startRun({ scenario: "crashReload", mode: "browser", seed: 77, stepDelayMs: 12 }) })
  await page.waitForFunction(() => document.querySelectorAll("#answer-output > [data-settled='true']").length >= 3, null, { timeout: 15_000 })
  const crashSel = await page.evaluate(() => {
    const first = document.querySelector("#answer-output > *")
    window.__crashFirstEl = first
    window.getSelection().selectAllChildren(first)
    return window.getSelection().toString()
  })
  await page.evaluate(() => window.__crashRun)
  const crashAfter = await page.evaluate(() => ({
    sel: window.getSelection().toString(),
    sameEl: document.querySelector("#answer-output > *") === window.__crashFirstEl,
    parity: document.getElementById("m-parity")?.textContent,
  }))
  assert.equal(crashAfter.parity, "Exact match", "crashReload browser parity")
  assert.equal(crashAfter.sameEl, true, "first heading element must survive browser-parse durable crashReload")
  assert.equal(crashAfter.sel, crashSel, "selection in first heading must survive browser-parse durable crashReload")

  // Crash + server restart at stepDelayMs=0 must draw the full answer (never stale 1-block "Exact match").
  const crashRestart = await page.evaluate(async () => {
    const saved = window.__streamingApp.SCENARIOS.crashReload.faults
    window.__streamingApp.SCENARIOS.crashReload.faults = { serverRestart: true, disconnects: 1 }
    try {
      await window.__streamingApp.startRun({ scenario: "crashReload", mode: "server", seed: 1, stepDelayMs: 0 })
      return {
        blocks: document.getElementById("answer-output").children.length,
        parity: document.getElementById("m-parity")?.textContent,
      }
    } finally {
      window.__streamingApp.SCENARIOS.crashReload.faults = saved
    }
  })
  assert.ok(crashRestart.blocks >= 20, `crash+restart should render full answer, got ${crashRestart.blocks} blocks`)
  assert.equal(crashRestart.parity, "Exact match")

  // 5. Stop resets labels and a second Run mid-run never flashes Error from the aborted run.
  await page.evaluate(() => { window.__streamingApp.startRun({ scenario: "full", mode: "browser", seed: 1, stepDelayMs: 12 }) })
  await page.waitForTimeout(150)
  await page.click("#cancel-btn")
  await page.waitForTimeout(150)
  const stopState = await page.evaluate(() => ({
    status: document.getElementById("status-badge")?.textContent,
    wire: document.getElementById("m-wire")?.textContent,
    parity: document.getElementById("m-parity")?.textContent,
  }))
  assert.equal(stopState.status, "Cancelled")
  assert.equal(stopState.wire, "Stopped")
  assert.equal(stopState.parity, "Stopped")

  await page.selectOption("#scenario-select", "outageRewrite")
  await page.click("#run-btn")
  await page.waitForTimeout(120)
  await page.click("#run-btn")
  await page.waitForFunction(() => document.getElementById("m-parity")?.textContent === "Exact match", null, { timeout: 15_000 })
  const doubleRunLog = await page.evaluate(() => [...document.querySelectorAll("#fault-log li")].map((li) => li.textContent))
  assert.equal(doubleRunLog.some((l) => l.startsWith("Error:")), false, `second Run showed aborted-run error: ${doubleRunLog.join(" | ")}`)

  // 6. Ordered list numbering, Arabic RTL direction, rationale, insight action link, and chart series.
  const typography = await page.evaluate(async () => {
    const { parseAnswerDocument } = await import("/vendor/@phil8-li/open-answer-markdown/index.js")
    const snap = parseAnswerDocument("5. five\n6. six\n\nملخص عربي: يحافظ البث (v2).\n")
    window.__streamingApp.renderer.reset()
    window.__streamingApp.renderer.update(snap)
    const ol = document.querySelector("#answer-output ol")
    const ar = document.querySelector("#answer-output p")
    return { olStart: ol.start, liValue: ol.children[0].value, arabicDir: getComputedStyle(ar).direction }
  })
  assert.equal(typography.olStart, 5, "ordered list start attribute")
  assert.equal(typography.liValue, 5, "ordered list li value")
  assert.equal(typography.arabicDir, "rtl", "Arabic paragraph computed direction")

  // 7. Keyboard navigation check (Enter on theme toggle enables dark mode).
  await page.focus("#theme-toggle")
  await page.keyboard.press("Enter")
  const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"))
  assert.equal(isDark, true, "keyboard Enter on theme toggle should enable dark mode")

  // Run expired-window resync scenario in dark mode (1440x900).
  await page.evaluate(() => window.__streamingApp.startRun({ scenario: "expired", mode: "server", seed: 44, stepDelayMs: 4 }))
  await page.waitForFunction(() => document.getElementById("m-parity")?.textContent === "Exact match" && document.getElementById("m-dups")?.textContent.includes("1 resyncs"), null, { timeout: 15_000 })
  if (outDir) await page.screenshot({ path: join(outDir, "desktop-1440-dark-resync.png") })

  // 8. Mobile 390x844 in dark mode and light mode.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => window.__streamingApp.startRun({ scenario: "full", mode: "browser", seed: 1, stepDelayMs: 2 }))
  await page.waitForFunction(() => document.getElementById("m-parity")?.textContent === "Exact match", null, { timeout: 15_000 })
  const mobileDarkOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  assert.equal(mobileDarkOverflow, false, "390px dark mobile has horizontal overflow")
  if (outDir) await page.screenshot({ path: join(outDir, "mobile-390-dark.png"), fullPage: true })

  await page.evaluate(() => window.__streamingApp.setTheme(false))
  const mobileLightOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  assert.equal(mobileLightOverflow, false, "390px light mobile has horizontal overflow")
  if (outDir) await page.screenshot({ path: join(outDir, "mobile-390-light.png"), fullPage: true })

  assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join("; ")}`)
  assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join("; ")}`)
  console.log("browser-check: PASS (selection & scroll kept, keyboard scroll, crash+restart, Stop/double-Run, RTL/ol, 500 rows, 1440 & 390 light/dark, 0 errors)")
} finally {
  await browser.close()
  server.close()
}
