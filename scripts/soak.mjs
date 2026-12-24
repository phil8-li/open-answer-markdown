import { existsSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath, pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import v8 from "node:v8"
import vm from "node:vm"
import { createAnswerMarkdownStream, parseAnswerMarkdown } from "../dist/index.js"

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

let gcFn = typeof globalThis.gc === "function" ? globalThis.gc : null
function runGC() {
  if (!gcFn) {
    try {
      v8.setFlagsFromString("--expose_gc")
      gcFn = vm.runInNewContext("gc")
    } catch {
      gcFn = null
    }
  }
  if (!gcFn) return false
  gcFn()
  gcFn()
  return true
}

function linearSlopeMBPerHour(samples) {
  if (samples.length < 2) return null
  const xs = samples.map((s) => s.elapsedSec / 3600)
  const ys = samples.map((s) => s.heapMB)
  const meanX = xs.reduce((a, b) => a + b, 0) / xs.length
  const meanY = ys.reduce((a, b) => a + b, 0) / ys.length
  let num = 0
  let den = 0
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i] - meanX
    num += dx * (ys[i] - meanY)
    den += dx * dx
  }
  if (den === 0) return 0
  return num / den
}

const args = process.argv.slice(2)
let minutes = 10
let seed = 20261223
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--minutes" && args[i + 1]) minutes = Number(args[++i])
  if (args[i] === "--seed" && args[i + 1]) seed = Number(args[++i])
}
if (!Number.isFinite(minutes) || minutes <= 0) {
  console.error(`Invalid --minutes value: ${minutes}`)
  process.exit(1)
}

const here = dirname(fileURLToPath(import.meta.url))
const docApiPath = resolve(here, "../dist/answer-document.js")
let docApi = null
if (existsSync(docApiPath)) {
  const mod = await import(pathToFileURL(docApiPath).href)
  if (
    typeof mod.createAnswerDocument === "function" &&
    typeof mod.parseAnswerDocument === "function"
  ) {
    docApi = mod
  }
}

const rand = mulberry32(seed)
const pick = (list) => list[Math.floor(rand() * list.length)]

const SNIPPETS = [
  "# Heading **Q3** 🚀\n\n",
  "Revenue grew **14.2%** in *東京* with `metric_1` and [ref](ref:doc-1).\n",
  "- Task item with **café** and `code`\n",
  "> [!NOTE] Quoted observation with *emphasis*.\n",
  "| Region | Q2 | Q3 |\n| --- | --- | --- |\n| 🇫🇷 | 10 | **20** |\n\n",
  "```ts\nconst score = 42\n```\n\n",
  '```chart\n{"title":"Sales","kind":"bar","labels":["Q1","Q2"],"series":[{"label":"A","values":[1,2]}]}\n```\n\n',
  "```context\ndoc-alpha\nrejected-id\ncustom:7\n```\n\n",
  "--- \n\n",
  "[^1]: Footnote text with [link](https://example.com/a)\n\n",
]

const POLICIES = [
  undefined,
  (id) => id.startsWith("doc-") || id.startsWith("custom:"),
]

const SLOT_COUNT = 100
const MAX_SLOT_CHARS = 16_384

function makeStreamSlot() {
  const streaming = rand() < 0.7
  const acceptReference = pick(POLICIES)
  const options = acceptReference ? { streaming, acceptReference } : { streaming }
  return {
    options,
    stream: createAnswerMarkdownStream(options),
    text: "",
    blocks: [],
  }
}

function makeDocSlot() {
  const acceptReference = pick(POLICIES)
  const options = acceptReference ? { acceptReference } : {}
  return {
    options,
    doc: docApi.createAnswerDocument(options),
    text: "",
    finished: false,
    rewritten: false,
  }
}

function normalizeDocNodes(nodes, includeKeys) {
  return nodes.map((n) => {
    const out = {
      settled: n.settled,
      block: JSON.parse(JSON.stringify(n.block)),
    }
    if (includeKeys) out.key = n.key
    if (n.indent) out.indent = n.indent
    if (n.marks && n.marks.length > 0) out.marks = n.marks
    if (n.info !== undefined) out.info = n.info
    if (n.dropped) out.dropped = n.dropped
    return out
  })
}

function editText(text) {
  const len = text.length
  const mode = Math.floor(rand() * 3)
  if (mode === 0) return `# Edit ${Math.floor(rand() * 100)}\n\n` + text
  if (mode === 1) return text.slice(0, Math.floor(len * 0.5))
  const cut = Math.floor(len * 0.3)
  return text.slice(0, cut) + "\n\n**Updated** text.\n\n" + text.slice(Math.min(len, cut + 40))
}

const streams = Array.from({ length: SLOT_COUNT }, makeStreamSlot)
const docs = docApi ? Array.from({ length: SLOT_COUNT }, makeDocSlot) : null

function stepOne(idx) {
  const s = streams[idx]
  if (s.text.length >= MAX_SLOT_CHARS || (s.text.length > 0 && rand() < 0.03)) {
    streams[idx] = makeStreamSlot()
  } else if (s.text.length > 0 && rand() < 0.2) {
    const next = editText(s.text)
    s.text = next
    s.blocks = rand() < 0.5 ? s.stream.diff(next).blocks : s.stream(next)
  } else {
    const chunk = pick(SNIPPETS)
    const sliceLen = 1 + Math.floor(rand() * chunk.length)
    const delta = chunk.slice(0, sliceLen)
    s.text += delta
    s.blocks = s.stream.append(delta).blocks
  }

  if (docs) {
    const d = docs[idx]
    if (d.finished || d.text.length >= MAX_SLOT_CHARS || (d.text.length > 0 && rand() < 0.03)) {
      docs[idx] = makeDocSlot()
    } else if (d.text.length > 0 && rand() < 0.15) {
      const next = editText(d.text)
      d.text = next
      d.doc.sync(next)
      d.rewritten = true
    } else if (d.text.length > 0 && rand() < 0.05) {
      d.doc.finish()
      d.finished = true
    } else {
      const chunk = pick(SNIPPETS)
      const delta = chunk.slice(0, 1 + Math.floor(rand() * chunk.length))
      d.text += delta
      d.doc.append(delta)
    }
  }
}

function checkSlot(idx) {
  const s = streams[idx]
  const expected = parseAnswerMarkdown(s.text, s.options)
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(s.blocks)), JSON.parse(JSON.stringify(expected)))) {
    return false
  }
  if (docs) {
    const d = docs[idx]
    let expectedSnap
    if (d.finished) {
      expectedSnap = docApi.parseAnswerDocument(d.text, d.options)
    } else {
      const fresh = docApi.createAnswerDocument(d.options)
      if (d.text.length > 0) fresh.append(d.text)
      expectedSnap = fresh.snapshot()
    }
    const actualSnap = d.doc.snapshot()
    if (actualSnap.withheld !== expectedSnap.withheld || actualSnap.finished !== expectedSnap.finished) {
      return false
    }
    const includeKeys = !d.rewritten
    if (
      !isDeepStrictEqual(
        normalizeDocNodes(actualSnap.nodes, includeKeys),
        normalizeDocNodes(expectedSnap.nodes, includeKeys),
      )
    ) {
      return false
    }
  }
  return true
}

// Warmup: populate all 100 slots and JIT-compile hot paths before baseline heap measurement
for (let w = 0; w < 5000; w++) stepOne(w % SLOT_COUNT)

const gcAvailable = runGC()
const startMs = performance.now()
const targetMs = minutes * 60_000
const samples = []

let updates = 0
let checks = 0
let mismatches = 0

function recordSample(minuteLabel) {
  const elapsedSec = (performance.now() - startMs) / 1000
  runGC()
  const heapMB = process.memoryUsage().heapUsed / (1024 * 1024)
  const sample = {
    minute: minuteLabel,
    elapsedSec: +elapsedSec.toFixed(2),
    heapMB: +heapMB.toFixed(3),
    updates,
    checks,
    mismatches,
  }
  samples.push(sample)
  console.log(
    `soak minute=${minuteLabel} elapsed=${sample.elapsedSec}s heapMB=${sample.heapMB} updates=${updates} checks=${checks} mismatches=${mismatches}`,
  )
}

console.log(
  `soak start: minutes=${minutes} seed=${seed} streams=${SLOT_COUNT} documents=${docs ? SLOT_COUNT : "skipped (dist/answer-document.js absent)"} gc=${gcAvailable}`,
)
recordSample(0)

let nextMinute = 1
while (performance.now() - startMs < targetMs) {
  for (let b = 0; b < 200; b++) {
    const idx = Math.floor(rand() * SLOT_COUNT)
    stepOne(idx)
    updates++
    if (updates % 1000 === 0) {
      checks++
      if (!checkSlot(idx)) mismatches++
    }
  }
  const elapsed = performance.now() - startMs
  while (elapsed >= nextMinute * 60_000 && nextMinute * 60_000 <= targetMs) {
    recordSample(nextMinute)
    nextMinute++
  }
  await new Promise((r) => setImmediate(r))
}

const finalElapsedSec = (performance.now() - startMs) / 1000
if (samples.length === 1 || finalElapsedSec - samples[samples.length - 1].elapsedSec >= 1) {
  recordSample(+(finalElapsedSec / 60).toFixed(2))
}

const slopeMBPerHour = linearSlopeMBPerHour(samples)
const summary = {
  seed,
  targetMinutes: minutes,
  realSeconds: +finalElapsedSec.toFixed(2),
  realMinutes: +(finalElapsedSec / 60).toFixed(3),
  streams: SLOT_COUNT,
  documents: docs ? SLOT_COUNT : 0,
  gcAvailable,
  updates,
  checks,
  mismatches,
  heapSlopeMBPerHour: slopeMBPerHour === null ? null : +slopeMBPerHour.toFixed(4),
  samples,
}
console.log("SOAK_SUMMARY " + JSON.stringify(summary))

if (mismatches > 0) {
  console.error(`Soak failed with ${mismatches} mismatches`)
  process.exit(1)
}
