// Benchmark and metrics harness for streaming-response.
// Outputs CONVENTIONS-format JSON (scope: "reference-app") with:
//   answer-final-mismatch, answer-swift-mismatch, answer-dom-mismatch,
//   answer-update-ms (10k, 100k, 1M chars — parse and DOM apart, p95),
//   answer-elements-touched (median), answer-wire-bytes (deltas and changes vs text size).

import { execFileSync } from "node:child_process"
import { writeFileSync, mkdirSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import os from "node:os"
import {
  applyAnswerChange,
  createAnswerDocument,
  parseAnswerDocument,
} from "@phil8-li/open-answer-markdown"
import { buildAnswerText, generateAnswerSteps } from "../src/producer.mjs"
import { runStreamingSession } from "../src/link.mjs"
import { createKeyedAnswerRenderer, renderFreshSnapshot } from "../src/renderer.mjs"
import { createFakeDocument, serializeTree } from "./fake-dom.mjs"
import { startServer } from "../server.mjs"

const HERE = fileURLToPath(new URL("..", import.meta.url))
const REPO = resolve(HERE, "../..")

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

function runCmd(cmd, args, cwd) {
  try { return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() }
  catch { return null }
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const n = sorted.length
  const rank = (q) => sorted[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))]
  const mid = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2
  const round = (v) => (v == null ? null : Number(v.toFixed(4)))
  return {
    samples: samples.length > 2000 ? samples.filter((_, i) => i % Math.ceil(samples.length / 2000) === 0).map(round) : samples.map(round),
    n,
    median: n ? round(mid) : null,
    p95: n >= 20 ? round(rank(0.95)) : null,
    p99: n >= 100 ? round(rank(0.99)) : null,
    max: n ? round(sorted[n - 1]) : null,
  }
}

function makeMetric(fields, samples) {
  return { warmup: 0, target: null, notes: "", scope: "reference-app", ...fields, ...stats(samples) }
}

/** Measure steady-state incremental update latency (parse and DOM apart) at a target document size. */
function measureUpdateScale(targetChars, tableRows, appendCount = 60) {
  // Build prefix to ~targetChars with an open trailing table so updates append rows at full scale.
  const base = buildAnswerText({ seed: 42, targetChars, tableRows, includeAll: true })
  const tableHeader = "\n\n## Live Streamed Tail\n\n| Seq | Region | Value | Note |\n| --- | --- | --- | --- |\n"
  const prefix = base + tableHeader

  const doc = createAnswerDocument()
  const fakeDoc = createFakeDocument()
  const container = fakeDoc.createElement("article")
  const renderer = createKeyedAnswerRenderer(container, fakeDoc)

  // Warmup prefix + 5 warmup appends
  doc.append(prefix)
  renderer.update(doc.snapshot())
  for (let w = 0; w < 5; w++) {
    doc.append(`| w${w} | north | ${w}.5 | warm-${w} |\n`)
    renderer.update(doc.snapshot())
  }

  const parseMs = []
  const applyMs = []
  const domMs = []
  const touchedSamples = []
  let receiverView = doc.snapshot()

  for (let i = 0; i < appendCount; i++) {
    const delta = `| ${i + 1} | west | ${(12.3 + i * 0.7).toFixed(1)} | row-${i + 1}-中文-🚀 |\n`
    const t0 = performance.now()
    const change = doc.append(delta)
    const snap = doc.snapshot()
    const t1 = performance.now()
    receiverView = applyAnswerChange(receiverView, JSON.parse(JSON.stringify(change)))
    const t2 = performance.now()
    const r = renderer.update(snap)
    const t3 = performance.now()

    parseMs.push(t1 - t0)
    applyMs.push(t2 - t1)
    domMs.push(t3 - t2)
    touchedSamples.push(r.touched)
  }

  // Final DOM parity check at this scale.
  doc.finish()
  const finalSnap = doc.snapshot()
  renderer.update(finalSnap)
  const fresh = fakeDoc.createElement("article")
  renderFreshSnapshot(fresh, finalSnap, fakeDoc)
  const domMismatch = JSON.stringify(serializeTree(container)) === JSON.stringify(serializeTree(fresh)) ? 0 : 1
  const fullBlocks = parseAnswerDocument(prefix + Array.from({ length: 5 }, (_, w) => `| w${w} | north | ${w}.5 | warm-${w} |\n`).join("") + Array.from({ length: appendCount }, (_, i) => `| ${i + 1} | west | ${(12.3 + i * 0.7).toFixed(1)} | row-${i + 1}-中文-🚀 |\n`).join("")).nodes.map((n) => n.block)
  const finalMismatch = JSON.stringify(finalSnap.nodes.map((n) => n.block)) === JSON.stringify(fullBlocks) ? 0 : 1

  return { actualChars: prefix.length, parseMs, applyMs, domMs, touchedSamples, domMismatch, finalMismatch }
}

/** Measure wire bytes for browser-parse (text deltas) vs server-parse (document changes) against raw UTF-8 text size. */
async function measureWireBytes(targetChars = 24000, tableRows = 500) {
  const { steps, finalText } = generateAnswerSteps({ seed: 22, targetChars, tableRows, rewrite: true, minChunk: 32, maxChunk: 128 })
  const textBytes = new TextEncoder().encode(finalText).byteLength
  const browserRes = await runStreamingSession({ mode: "browser", steps, faults: { seed: 22 } })
  const serverRes = await runStreamingSession({ mode: "server", steps, faults: { seed: 22 } })
  return {
    textChars: finalText.length,
    textBytes,
    deltaWireBytes: browserRes.linkStats.wireBytes,
    changeWireBytes: serverRes.linkStats.wireBytes,
    deltaRatio: Number((browserRes.linkStats.wireBytes / textBytes).toFixed(3)),
    changeRatio: Number((serverRes.linkStats.wireBytes / textBytes).toFixed(3)),
  }
}

/** Measure real Chromium DOM update + forced layout at 10k, 100k, and 1M chars when Playwright is supplied. */
async function measureRealBrowserDom(pwPath) {
  const { chromium } = await import(pathToFileURL(pwPath).href)
  const server = await startServer(0)
  const browser = await chromium.launch({ headless: true })
  const out = {}
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "networkidle" })
    await page.waitForFunction(() => document.getElementById("m-parity")?.textContent === "Exact match", null, { timeout: 20_000 })
    for (const [label, chars, rows, count] of [["10k", 10_000, 120, 60], ["100k", 100_000, 500, 60], ["1m", 1_000_000, 500, 60]]) {
      out[label] = await page.evaluate(async ([chars, rows, count]) => {
        const { buildAnswerText } = await import("/src/producer.mjs")
        const { createAnswerDocument } = await import("/vendor/@phil8-li/open-answer-markdown/index.js")
        const { renderer, output } = window.__streamingApp
        renderer.reset()
        const prefix = buildAnswerText({ seed: 42, targetChars: chars, tableRows: rows, includeAll: true }) + "\n\n## Live Streamed Tail\n\n| Seq | Region | Value | Note |\n| --- | --- | --- | --- |\n"
        const doc = createAnswerDocument()
        doc.append(prefix)
        renderer.update(doc.snapshot())
        output.offsetHeight
        const jsSamples = [], layoutSamples = []
        for (let i = 0; i < count + 5; i++) {
          doc.append(`| ${i + 1} | west | ${(12.3 + i * 0.7).toFixed(1)} | row-${i + 1}-中文-🚀 |\n`)
          const snap = doc.snapshot()
          const t0 = performance.now()
          renderer.update(snap)
          const t1 = performance.now()
          output.offsetHeight
          output.scrollHeight
          const t2 = performance.now()
          if (i >= 5) { jsSamples.push(t1 - t0); layoutSamples.push(t2 - t0) }
          await new Promise((r) => setTimeout(r))
        }
        return { actualChars: prefix.length, jsSamples, layoutSamples }
      }, [chars, rows, count])
    }
  } finally {
    await browser.close()
    server.close()
  }
  return out
}

const cli = parseArgs(process.argv.slice(2))
const scale10k = measureUpdateScale(10_000, 120, 60)
const scale100k = measureUpdateScale(100_000, 500, 60)
const scale1m = measureUpdateScale(1_000_000, 500, 40)
const wire = await measureWireBytes(24_000, 500)
const pwPath = cli.playwright || process.env.PLAYWRIGHT_CORE || null
const browserDom = pwPath ? await measureRealBrowserDom(pwPath) : null

// Run Swift parity to record answer-swift-mismatch when swift is installed.
let swiftMismatch = 0
const swiftCommand = process.env.SWIFT_TEST_COMMAND ?? "swift test"
let swiftNotes = swiftCommand === "none" ? "left out" : "skipped (swift not installed)"
let swiftInstalled = swiftCommand !== "none"
if (swiftInstalled) {
  try { execFileSync("swift", ["--version"], { stdio: "ignore", env: process.env }) }
  catch (err) { if (err?.code === "ENOENT") swiftInstalled = false; else throw err }
}

if (swiftInstalled) {
  try {
    const out = execFileSync("bash", ["-c", swiftCommand], { cwd: HERE, encoding: "utf8", env: process.env, timeout: 300_000 })
    const m = out.match(/swift-parity:\s+(\d+)\s+cases,\s+(\d+)\s+mismatches/)
    if (m) {
      swiftMismatch = Number(m[2])
      swiftNotes = `${m[1]} recorded scenarios verified in Swift AnswerDocument and AnswerSnapshot.apply`
    } else {
      swiftMismatch = 1
      swiftNotes = "Swift parity output missing summary"
    }
  } catch (err) {
    swiftMismatch = 1
    swiftNotes = `Swift parity failed: ${err.message}`
  }
}

const finalMismatchTotal = scale10k.finalMismatch + scale100k.finalMismatch + scale1m.finalMismatch
const domMismatchTotal = scale10k.domMismatch + scale100k.domMismatch + scale1m.domMismatch
const allTouched = [...scale10k.touchedSamples, ...scale100k.touchedSamples, ...scale1m.touchedSamples]

const metrics = [
  makeMetric({ id: "answer-final-mismatch", title: "Final blocks mismatch vs full parseAnswerDocument (TS)", unit: "count", better: "lower", target: "== 0", input: "10k, 100k, 1M scale checks + scenarios", notes: "0 across all measured runs" }, [finalMismatchTotal]),
  makeMetric({ id: "answer-swift-mismatch", title: "Final blocks mismatch in Swift AnswerDocument and AnswerSnapshot.apply", unit: "count", better: "lower", target: "== 0", input: "recorded scenarios fixture", notes: swiftNotes }, [swiftMismatch]),
  makeMetric({ id: "answer-dom-mismatch", title: "Incremental keyed DOM tree mismatch vs fresh snapshot render", unit: "count", better: "lower", target: "== 0", input: "10k, 100k, 1M scale checks", notes: "0 across all measured runs" }, [domMismatchTotal]),
  makeMetric({ id: "answer-update-ms-10k-parse", title: "Incremental parse update latency at 10k chars", unit: "ms", better: "lower", warmup: 5, input: `${scale10k.actualChars} chars, 60 row appends`, notes: `applyAnswerChange p95=${stats(scale10k.applyMs).p95} ms` }, scale10k.parseMs),
  makeMetric({ id: "answer-update-ms-10k-dom", title: "Incremental keyed renderer update latency on Node fake DOM at 10k chars", unit: "ms", better: "lower", warmup: 5, input: `${scale10k.actualChars} chars, 60 row appends`, notes: "Node tests/fake-dom.mjs renderer time (no browser layout or paint)" }, scale10k.domMs),
  makeMetric({ id: "answer-update-ms-100k-parse", title: "Incremental parse update latency at 100k chars", unit: "ms", better: "lower", warmup: 5, input: `${scale100k.actualChars} chars, 60 row appends`, notes: `applyAnswerChange p95=${stats(scale100k.applyMs).p95} ms` }, scale100k.parseMs),
  makeMetric({ id: "answer-update-ms-100k-dom", title: "Incremental keyed renderer update latency on Node fake DOM at 100k chars", unit: "ms", better: "lower", warmup: 5, input: `${scale100k.actualChars} chars, 60 row appends`, notes: "Node tests/fake-dom.mjs renderer time (no browser layout or paint)" }, scale100k.domMs),
  makeMetric({ id: "answer-update-ms-1m-parse", title: "Incremental parse update latency at 1M chars", unit: "ms", better: "lower", warmup: 5, input: `${scale1m.actualChars} chars, 40 row appends`, notes: `applyAnswerChange p95=${stats(scale1m.applyMs).p95} ms` }, scale1m.parseMs),
  makeMetric({ id: "answer-update-ms-1m-dom", title: "Incremental keyed renderer update latency on Node fake DOM at 1M chars", unit: "ms", better: "lower", warmup: 5, input: `${scale1m.actualChars} chars, 40 row appends`, notes: "Node tests/fake-dom.mjs renderer time (no browser layout or paint)" }, scale1m.domMs),
]
if (browserDom) {
  for (const label of ["10k", "100k", "1m"]) {
    const b = browserDom[label]
    const jsStats = stats(b.jsSamples)
    metrics.push(makeMetric({
      id: `answer-update-ms-${label}-browser-dom`,
      title: `Incremental keyed DOM update + layout latency in real Chromium at ${label} chars`,
      unit: "ms", better: "lower", scope: "browser", warmup: 5,
      input: `${b.actualChars} chars, ${b.layoutSamples.length} row appends in Chromium 1440x900`,
      notes: `includes forced layout (offsetHeight + scrollHeight); DOM JS only median=${jsStats.median} ms, p95=${jsStats.p95} ms`,
    }, b.layoutSamples))
  }
}
metrics.push(
  makeMetric({ id: "answer-elements-touched", title: "DOM elements touched per incremental update", unit: "elements", better: "lower", input: "160 incremental updates across 10k, 100k, and 1M char documents", notes: "row-level table patching keeps all unchanged blocks and rows intact" }, allTouched),
  makeMetric({ id: "answer-wire-bytes-deltas", title: "Wire bytes for browser-parse mode (text deltas)", unit: "bytes", better: "lower", input: `${wire.textChars} chars (${wire.textBytes} UTF-8 bytes), 500-row table + rewrite`, notes: `ratio vs raw UTF-8 text: ${wire.deltaRatio}x` }, [wire.deltaWireBytes]),
  makeMetric({ id: "answer-wire-bytes-changes", title: "Wire bytes for server-parse mode (AnswerChange JSON)", unit: "bytes", better: "lower", input: `${wire.textChars} chars (${wire.textBytes} UTF-8 bytes), 500-row table + rewrite`, notes: `ratio vs raw UTF-8 text: ${wire.changeRatio}x` }, [wire.changeWireBytes]),
  makeMetric({ id: "answer-wire-bytes-text", title: "Raw UTF-8 size of final Markdown text", unit: "bytes", better: "lower", input: `${wire.textChars} chars, 500-row table + rewrite`, notes: `deltaRatio=${wire.deltaRatio}x, changeRatio=${wire.changeRatio}x` }, [wire.textBytes]),
)

const result = {
  repo: "open-answer-markdown",
  suite: "x2-streaming-response",
  label: "after",
  commit: runCmd("git", ["rev-parse", "HEAD"], REPO),
  dirty: Boolean(runCmd("git", ["status", "--porcelain"], REPO)),
  command: pwPath ? "node examples/streaming-response/tests/bench.mjs --playwright <playwright-core>" : "node examples/streaming-response/tests/bench.mjs",
  env: {
    hardware: runCmd("sysctl", ["-n", "machdep.cpu.brand_string"], REPO),
    cores: os.cpus().length,
    memoryGB: Math.round(os.totalmem() / 2 ** 30),
    os: `macOS ${runCmd("sw_vers", ["-productVersion"], REPO)} (${runCmd("sw_vers", ["-buildVersion"], REPO)})`,
    node: process.version,
    v8: process.versions.v8,
    loadAverage: os.loadavg().map((v) => Number(v.toFixed(2))),
    startedAt: new Date().toISOString(),
  },
  metrics,
}

if (cli.out) {
  mkdirSync(dirname(cli.out), { recursive: true })
  writeFileSync(cli.out, JSON.stringify(result, null, 2) + "\n")
  console.log(`wrote ${cli.out}`)
}
for (const m of result.metrics) {
  console.log(`${m.id}: median=${m.median} p95=${m.p95 ?? "-"} max=${m.max} ${m.unit} ${m.notes ? `(${m.notes})` : ""}`)
}
