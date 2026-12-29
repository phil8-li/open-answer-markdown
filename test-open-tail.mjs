import { readFileSync } from "node:fs"
import { test } from "node:test"
import assert from "node:assert/strict"
import { createAnswerDocument, parseAnswerDocument, readAnswerNodes } from "./dist/answer-document.js"
import {
  answerSnapshotBlocks,
  applyAnswerBlockPatches,
  applyAnswerChange,
  createAnswerMarkdownStream,
  emptyAnswerSnapshot,
  parseAnswerMarkdown,
} from "./dist/index.js"
import { shownLength } from "./scripts/hold-oracle.mjs"

const SEED = 20261225
const SMALL = 512
const PAD = "ordinary text ".repeat(40).slice(0, 520)
const plain = (value) => JSON.parse(JSON.stringify(value))
const noRef = { acceptReference: () => false }

// Recorded baseline counts on commit 59192b9 (step=1 and step=64, without/with acceptReference).
const BASELINE = {
  table8kStep1: { doc: 33_644_012, stream: 33_636_088 },
  table8kStep64: { doc: 541_880, stream: 533_680 },
  marker8kStep1: { doc: 33_583_106, stream: 33_574_915 },
  marker8kStep64: { doc: 544_772, stream: 536_578 },
  plain8kStep1: { doc: 154_370, stream: 154_368 },
  contBold4kStep1: { doc: 8_403_970, stream: 8_399_874 },
  listUl4kStep1: { doc: 8_402_946, stream: 8_398_851 },
  listOl4kStep1: { doc: 8_407_043, stream: 8_402_950 },
  openLink4kStep1: { doc: 8_443_994, stream: 8_439_886 },
  tickStars4kStep1: { doc: 8_398_849, stream: 8_394_753 },
  starCodeSpans4kStep1: { doc: 6_338_567, stream: 6_334_468 },
  headingAtx4kStep1: { doc: 8_402_946, stream: 8_398_851 },
  boldLabelLines16kStep1: { doc: 195_741, stream: 197_185 },
}

const SHAPES = {
  table: (n) => `| a | b |\n| --- | --- |\n| 1 | ${"文".repeat(n)} |`,
  tableNoLead: (n) => `a | b\n--- | ---\n1 | ${"文".repeat(n)}`,
  tableNoTrail: (n) => `| a | b |\n| --- | --- |\n| 1 | ${"文".repeat(n)}`,
  tableAfterRows: (n) => `| a | b |\n| --- | --- |\n${"| 1 | 2 |\n".repeat(80)}| 3 | ${"文".repeat(n)} |`,
  plain: (n) => "文".repeat(n),
  marker: (n) => `**${"文".repeat(n)}`,
  markerMultiLine: (n) => `**a\n${"文".repeat(n)}`,
  contBold: (n) => `a\n**${"文".repeat(n)}`,
  listUl: (n) => `- ${"文".repeat(n)}`,
  listOl: (n) => `1. ${"文".repeat(n)}`,
  listAfterItems: (n) => `${"- item\n".repeat(100)}- ${"文".repeat(n)}`,
  openLink: (n) => `[a](https://${"a".repeat(n)}`,
  tickStars: (n) => `\`${"a*".repeat(Math.ceil(n / 2)).slice(0, n)}`,
  tickBrackets: (n) => `\`${"a[".repeat(Math.ceil(n / 2)).slice(0, n)}`,
  boldParens: (n) => `x **${"a(".repeat(Math.ceil(n / 2)).slice(0, n)}`,
  boldTicks: (n) => `x **${"a\`".repeat(Math.ceil(n / 2)).slice(0, n)}`,
  starParens: (n) => `x *${"a(".repeat(Math.ceil(n / 2)).slice(0, n)}`,
  starCodeSpans: (n) => `x *${"`a` ".repeat(Math.ceil(n / 4)).slice(0, n)}`,
  bracketStars: (n) => `[${"a*".repeat(Math.ceil(n / 2)).slice(0, n)}`,
  quoteTickStars: (n) => `> \`${"a*".repeat(Math.ceil(n / 2)).slice(0, n)}`,
  boldLabelLines: (n) => `Intro\n${"**Label:** some words that follow\n".repeat(Math.ceil(Math.max(1, n - 6) / 34))}`,
  headingH1: (n) => `# ${"文".repeat(n)}`,
  headingH2: (n) => `## ${"文".repeat(n)}`,
  headingH3: (n) => `### ${"文".repeat(n)}`,
  headingH4: (n) => `#### ${"文".repeat(n)}`,
  boldMid: (n) => `prefix **${"文".repeat(n)}`,
  tickPlain: (n) => `\`${"文".repeat(n)}`,
  bracketPlain: (n) => `x [${"文".repeat(n)}`,
  quotePlain: (n) => `> ${"文".repeat(n)}`,
  quoteBold: (n) => `> **${"文".repeat(n)}`,
  mathUnclosed: (n) => `x $$${"a*".repeat(Math.ceil(n / 2)).slice(0, n)}`,
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomChunks(text, rand) {
  const chunks = []
  let i = 0
  while (i < text.length) {
    const r = rand()
    const size = r < 0.45 ? 1 : r < 0.7 ? 1 + Math.floor(rand() * 7) : r < 0.9 ? 8 + Math.floor(rand() * 64) : 64 + Math.floor(rand() * 256)
    chunks.push(text.slice(i, i + size))
    i += size
  }
  return chunks
}

function fixedChunks(text, size) {
  const chunks = []
  for (let i = 0; i < text.length; i += size) chunks.push(text.slice(i, i + size))
  return chunks
}

/** Measures incremental parser work without issuing an extra empty append after the loop. */
function measure(text, step, options = {}, { checkReceiver = false, compareFullParse = true } = {}) {
  const doc = createAnswerDocument(options)
  const stream = createAnswerMarkdownStream({ streaming: true, ...options })
  let view = emptyAnswerSnapshot
  let lastStream = { blocks: [] }
  for (let i = 0; i < text.length; i += step) {
    const chunk = text.slice(i, i + step)
    const change = doc.append(chunk)
    if (checkReceiver) view = applyAnswerChange(view, JSON.parse(JSON.stringify(change)))
    lastStream = stream.append(chunk)
  }
  const endChange = doc.finish()
  if (checkReceiver) view = applyAnswerChange(view, JSON.parse(JSON.stringify(endChange)))

  const docSnap = doc.snapshot()
  const docBlocks = answerSnapshotBlocks(docSnap)
  if (checkReceiver) assert.deepEqual(plain(view), plain(docSnap), "receiver snapshot diverged from document")
  assert.deepEqual(plain(docSnap.nodes), plain(parseAnswerDocument(text, options).nodes), "document diverged from parseAnswerDocument")
  if (compareFullParse) {
    assert.deepEqual(plain(docBlocks), plain(parseAnswerMarkdown(text, options)), "document diverged from parseAnswerMarkdown")
  }
  assert.deepEqual(plain(lastStream.blocks), plain(parseAnswerMarkdown(text, { streaming: true, ...options })), "stream diverged from parseAnswerMarkdown({ streaming: true })")

  return {
    len: text.length,
    doc: doc.stats().parsed,
    stream: stream.stats().reparsedChars,
    rewrites: doc.stats().rewrites,
    invalidations: stream.stats().invalidations,
  }
}

function assertLinearCurve(label, results, { maxTopDoc, maxTopStream, maxRatio = 2.2, maxMarginal, baseline }) {
  const [r1, r2] = results.slice(-2)
  const docRatio = r2.doc / r1.doc
  const streamRatio = r2.stream / r1.stream
  const note = baseline ? ` (baseline 59192b9: doc=${baseline.doc.toLocaleString("en-US")}, stream=${baseline.stream.toLocaleString("en-US")})` : ""
  assert.ok(
    r2.doc <= maxTopDoc,
    `${label}: doc.parsed=${r2.doc.toLocaleString("en-US")} exceeds limit ${maxTopDoc.toLocaleString("en-US")}${note}`,
  )
  assert.ok(
    r2.stream <= maxTopStream,
    `${label}: stream.reparsedChars=${r2.stream.toLocaleString("en-US")} exceeds limit ${maxTopStream.toLocaleString("en-US")}${note}`,
  )
  assert.ok(
    docRatio <= maxRatio,
    `${label}: doc doubling ratio ${docRatio.toFixed(2)}x (${r1.doc} -> ${r2.doc}) exceeds ${maxRatio}x${note}`,
  )
  assert.ok(
    streamRatio <= maxRatio,
    `${label}: stream doubling ratio ${streamRatio.toFixed(2)}x (${r1.stream} -> ${r2.stream}) exceeds ${maxRatio}x${note}`,
  )
  if (maxMarginal !== undefined) {
    const span = r2.len - r1.len
    const docMarginal = (r2.doc - r1.doc) / span
    const streamMarginal = (r2.stream - r1.stream) / span
    assert.ok(docMarginal <= maxMarginal, `${label}: doc marginal ${docMarginal.toFixed(2)} chars/ch exceeds ${maxMarginal}${note}`)
    assert.ok(streamMarginal <= maxMarginal, `${label}: stream marginal ${streamMarginal.toFixed(2)} chars/ch exceeds ${maxMarginal}${note}`)
  }
}

function verifyEndState(text, chunks, options = {}, { compareMathFreeFullParse = true } = {}) {
  const doc = createAnswerDocument(options)
  const stream = createAnswerMarkdownStream({ streaming: true, ...options })
  let view = emptyAnswerSnapshot
  const patched = []
  let lastStream = { blocks: [] }
  for (const chunk of chunks) {
    const change = doc.append(chunk)
    view = applyAnswerChange(view, JSON.parse(JSON.stringify(change)))
    lastStream = stream.append(chunk)
    applyAnswerBlockPatches(patched, lastStream.patches)
  }
  const finalChange = doc.finish()
  view = applyAnswerChange(view, JSON.parse(JSON.stringify(finalChange)))

  const docSnap = doc.snapshot()
  const fullDoc = parseAnswerDocument(text, options)
  assert.deepEqual(plain(view), plain(docSnap), "JSON receiver snapshot != document snapshot")
  assert.deepEqual(plain(docSnap.nodes), plain(fullDoc.nodes), "document snapshot != parseAnswerDocument")
  if (compareMathFreeFullParse) {
    assert.deepEqual(plain(answerSnapshotBlocks(docSnap)), plain(parseAnswerMarkdown(text, { ...options, extendedMarkdown: true })), "document blocks != parseAnswerMarkdown")
  }
  const expectedStream = parseAnswerMarkdown(text, { streaming: true, ...options })
  assert.deepEqual(plain(lastStream.blocks), plain(expectedStream), "stream blocks != parseAnswerMarkdown(streaming: true)")
  assert.deepEqual(plain(patched), plain(expectedStream), "patched stream blocks != parseAnswerMarkdown(streaming: true)")
}

function verifyEveryCheckpoint(label, text, chunks, {
  options = {},
  sampleEvery = 1,
  alwaysAt = () => false,
  checkDoc = true,
  checkStream = true,
  checkReceiver = true,
  docOracle = (shownText, opts) => readAnswerNodes(shownText, false, opts),
  streamOracle = (prefix, opts) => parseAnswerMarkdown(prefix, { streaming: true, ...opts }),
  holdOracle = shownLength,
} = {}) {
  const doc = checkDoc ? createAnswerDocument(options) : null
  const stream = checkStream ? createAnswerMarkdownStream({ streaming: true, ...options }) : null
  let view = emptyAnswerSnapshot
  let prefix = ""
  for (let idx = 0; idx < chunks.length; idx++) {
    const chunk = chunks[idx]
    prefix += chunk
    let change
    if (doc) {
      change = doc.append(chunk)
      if (checkReceiver) view = applyAnswerChange(view, JSON.parse(JSON.stringify(change)))
    }
    const streamUpdate = stream ? stream.append(chunk) : null
    const shouldCheck = idx === chunks.length - 1 || idx % sampleEvery === 0 || alwaysAt(prefix, idx)
    if (!shouldCheck) continue

    if (doc) {
      const snap = doc.snapshot()
      const shown = holdOracle(prefix)
      assert.equal(doc.stats().held, prefix.length - shown, `${label}@${idx}: held mismatch for tail ${JSON.stringify(prefix.slice(-20))}`)
      const expected = docOracle(prefix.slice(0, shown).toWellFormed(), options)
      assert.deepEqual(
        plain(snap.nodes),
        plain(expected.nodes),
        `${label}@${idx}: doc mismatch for tail ${JSON.stringify(prefix.slice(-24))}`,
      )
      assert.equal(snap.withheld, expected.withheld, `${label}@${idx}: withheld mismatch`)
      if (checkReceiver) assert.deepEqual(plain(view), plain(snap), `${label}@${idx}: receiver mismatch`)
    }
    if (streamUpdate) {
      const expectedStream = streamOracle(prefix, options)
      assert.deepEqual(
        plain(streamUpdate.blocks),
        plain(expectedStream),
        `${label}@${idx}: stream mismatch for tail ${JSON.stringify(prefix.slice(-24))}`,
      )
    }
  }
  if (doc) {
    const endChange = doc.finish()
    if (checkReceiver) view = applyAnswerChange(view, JSON.parse(JSON.stringify(endChange)))
    const snap = doc.snapshot()
    assert.deepEqual(plain(snap.nodes), plain(parseAnswerDocument(text, options).nodes), `${label}@finish: doc mismatch`)
    if (checkReceiver) assert.deepEqual(plain(view), plain(snap), `${label}@finish: receiver mismatch`)
  }
}

function firstFailurePrefix(text, chunks, predicate) {
  let prefix = ""
  const taken = []
  for (let i = 0; i < chunks.length; i++) {
    prefix += chunks[i]
    taken.push(chunks[i])
    const reason = predicate(prefix, taken, i)
    if (reason) return { step: i, prefixLen: prefix.length, chunk: chunks[i], reason, trace: taken.slice(-6) }
  }
  return null
}

// ---- Baseline reproduction & scaling assertions ----

test("baseline plain control: step=1 and step=64 scale linearly past the small-region threshold", () => {
  for (const options of [{}, noRef]) {
    const tag = options.acceptReference ? "ref" : "default"
    const s1 = [2048, 4096, 8192].map((n) => measure(SHAPES.plain(n), 1, options, { checkReceiver: n === 2048 }))
    assertLinearCurve(`plain/${tag}/step=1`, s1, {
      maxTopDoc: 250_000, maxTopStream: 250_000, maxRatio: 1.5, maxMarginal: 8, baseline: BASELINE.plain8kStep1,
    })
    const s64 = [2048, 4096, 8192].map((n) => measure(SHAPES.plain(n), 64, options, { checkReceiver: true }))
    assertLinearCurve(`plain/${tag}/step=64`, s64, { maxTopDoc: 25_000, maxTopStream: 25_000, maxRatio: 2.2, maxMarginal: 4 })
  }
})

test("open table row: step=1 and step=64 avoid quadratic reparsing across 2K/4K/8K", () => {
  for (const options of [{}, noRef]) {
    const tag = options.acceptReference ? "ref" : "default"
    const s1 = [2048, 4096, 8192].map((n) => measure(SHAPES.table(n), 1, options))
    assertLinearCurve(`table/${tag}/step=1`, s1, {
      maxTopDoc: 1_000_000, maxTopStream: 1_000_000, maxRatio: 2.2, maxMarginal: 32, baseline: BASELINE.table8kStep1,
    })
    assertLinearCurve(`table/${tag}/step=1 (2K->4K)`, s1.slice(0, 2), { maxTopDoc: 600_000, maxTopStream: 600_000, maxRatio: 2.2 })
    const s64 = [2048, 4096, 8192].map((n) => measure(SHAPES.table(n), 64, options, { checkReceiver: true }))
    assertLinearCurve(`table/${tag}/step=64`, s64, {
      maxTopDoc: 54_000, maxTopStream: 54_000, maxRatio: 2.5, baseline: BASELINE.table8kStep64,
    })
  }
})

test("open table row variants: no leading pipe, no trailing pipe, and post-row tail stay linear", () => {
  for (const name of ["tableNoLead", "tableNoTrail", "tableAfterRows"]) {
    const s1 = [2048, 4096].map((n) => measure(SHAPES[name](n), 1))
    assertLinearCurve(`${name}/step=1`, s1, { maxTopDoc: 600_000, maxTopStream: 600_000, maxRatio: 2.2, maxMarginal: 32 })
  }
})

test("unclosed ** at paragraph start: step=1 and step=64 avoid quadratic reparsing across 2K/4K/8K", () => {
  for (const options of [{}, noRef]) {
    const tag = options.acceptReference ? "ref" : "default"
    const s1 = [2048, 4096, 8192].map((n) => measure(SHAPES.marker(n), 1, options))
    assertLinearCurve(`marker/${tag}/step=1`, s1, {
      maxTopDoc: 1_000_000, maxTopStream: 1_000_000, maxRatio: 2.2, maxMarginal: 32, baseline: BASELINE.marker8kStep1,
    })
    assertLinearCurve(`marker/${tag}/step=1 (2K->4K)`, s1.slice(0, 2), { maxTopDoc: 600_000, maxTopStream: 600_000, maxRatio: 2.2 })
    const s64 = [2048, 4096, 8192].map((n) => measure(SHAPES.marker(n), 64, options, { checkReceiver: true }))
    assertLinearCurve(`marker/${tag}/step=64`, s64, {
      maxTopDoc: 54_000, maxTopStream: 54_000, maxRatio: 2.5, baseline: BASELINE.marker8kStep64,
    })
  }
  const ml = [2048, 4096].map((n) => measure(SHAPES.markerMultiLine(n), 1))
  assertLinearCurve("markerMultiLine/step=1", ml, { maxTopDoc: 600_000, maxTopStream: 600_000, maxRatio: 2.2, maxMarginal: 32 })
})

test("unclosed ** on continuation line: avoids quadratic reparsing across 2K/4K", () => {
  const s1 = [2048, 4096].map((n) => measure(SHAPES.contBold(n), 1))
  assertLinearCurve("contBold/step=1", s1, {
    maxTopDoc: 600_000, maxTopStream: 600_000, maxRatio: 2.2, maxMarginal: 32, baseline: BASELINE.contBold4kStep1,
  })
})

test("open list items (unordered, ordered, and trailing): avoid quadratic reparsing across 2K/4K", () => {
  for (const [name, baseline] of [
    ["listUl", BASELINE.listUl4kStep1],
    ["listOl", BASELINE.listOl4kStep1],
    ["listAfterItems", undefined],
  ]) {
    const s1 = [2048, 4096].map((n) => measure(SHAPES[name](n), 1))
    assertLinearCurve(`${name}/step=1`, s1, { maxTopDoc: 600_000, maxTopStream: 600_000, maxRatio: 2.2, maxMarginal: 32, baseline })
  }
})

test("open link destination: avoids quadratic reparsing across 2K/4K", () => {
  const s1 = [2048, 4096].map((n) => measure(SHAPES.openLink(n), 1))
  assertLinearCurve("openLink/step=1", s1, {
    maxTopDoc: 600_000, maxTopStream: 600_000, maxRatio: 2.2, maxMarginal: 32, baseline: BASELINE.openLink4kStep1,
  })
})

test("unclosed inline markers with non-closing marks: avoid quadratic reparsing across 2K/4K", () => {
  for (const [name, baseline] of [
    ["tickStars", BASELINE.tickStars4kStep1],
    ["tickBrackets", undefined],
    ["boldParens", undefined],
    ["boldTicks", undefined],
    ["starParens", undefined],
    ["starCodeSpans", BASELINE.starCodeSpans4kStep1],
    ["bracketStars", undefined],
    ["quoteTickStars", undefined],
  ]) {
    const s1 = [2048, 4096].map((n) => measure(SHAPES[name](n), 1))
    assertLinearCurve(`${name}/step=1`, s1, { maxTopDoc: 800_000, maxTopStream: 800_000, maxRatio: 2.2, maxMarginal: 64, baseline })
  }
})

test("open ATX heading (# / ## / ###): avoids quadratic reparsing across 2K/4K", () => {
  for (const [name, baseline] of [
    ["headingH1", BASELINE.headingAtx4kStep1],
    ["headingH2", undefined],
    ["headingH3", undefined],
  ]) {
    const s1 = [2048, 4096].map((n) => measure(SHAPES[name](n), 1))
    assertLinearCurve(`${name}/step=1`, s1, { maxTopDoc: 600_000, maxTopStream: 600_000, maxRatio: 2.2, maxMarginal: 32, baseline })
  }
})

test("regression guard: repeated **Label:** continuation lines stay linear across 4K/8K/16K", () => {
  const s1 = [4096, 8192, 16384].map((n) => measure(SHAPES.boldLabelLines(n), 1))
  assertLinearCurve("boldLabelLines/step=1 (8K->16K)", s1, {
    maxTopDoc: 400_000, maxTopStream: 400_000, maxRatio: 1.8, maxMarginal: 16, baseline: BASELINE.boldLabelLines16kStep1,
  })
  assertLinearCurve("boldLabelLines/step=1 (4K->8K)", s1.slice(0, 2), { maxTopDoc: 300_000, maxTopStream: 300_000, maxRatio: 1.8 })
})

test("already-linear open-tail controls: mid-paragraph **, stray backtick, bracket, quote, math, h4", () => {
  for (const name of ["boldMid", "tickPlain", "bracketPlain", "quotePlain", "quoteBold", "mathUnclosed", "headingH4"]) {
    const s1 = [2048, 4096].map((n) => measure(SHAPES[name](n), 1, {}, { compareFullParse: name !== "mathUnclosed" }))
    assertLinearCurve(`${name}/step=1`, s1, { maxTopDoc: 250_000, maxTopStream: 250_000, maxRatio: 1.5, maxMarginal: 8 })
  }
})

test("minimal superlinear onset boundary: per-step work past SMALL=512 drops to O(1)", () => {
  for (const name of ["table", "marker", "contBold", "listUl", "openLink", "tickStars"]) {
    const text = SHAPES[name](640)
    const doc = createAnswerDocument()
    const stream = createAnswerMarkdownStream({ streaming: true })
    let prevDoc = 0
    let prevStream = 0
    let maxDoc = 0
    let maxStream = 0
    let docAt513 = 0
    for (let i = 0; i < text.length; i++) {
      doc.append(text[i])
      stream.append(text[i])
      const dd = doc.stats().parsed - prevDoc
      const ds = stream.stats().reparsedChars - prevStream
      prevDoc = doc.stats().parsed
      prevStream = stream.stats().reparsedChars
      if (i === SMALL) docAt513 = dd
      if (i >= SMALL + 80 && i < SMALL + 110) {
        if (dd > maxDoc) maxDoc = dd
        if (ds > maxStream) maxStream = ds
      }
    }
    assert.ok(
      maxDoc <= 64 && maxStream <= 64,
      `${name}: minimal onset counterexample len=${text.length}, docDelta@513=${docAt513}, maxDocDelta[${SMALL + 80}..${SMALL + 109}]=${maxDoc}, maxStreamDelta=${maxStream} (expected <= 64)`,
    )
  }
})

// ---- Exact intermediate-checkpoint streaming oracle tests ----

test("intermediate oracle: unclosed ** promoted, aborted, or escaped at every boundary", () => {
  const cases = [
    ["marker-close", `**${"文".repeat(600)}**`],
    ["marker-close-colon", `**${"文".repeat(600)}**:`],
    ["marker-close-space-text", `**${"文".repeat(600)}** x`],
    ["marker-close-newline", `**${"文".repeat(600)}**\nnext`],
    ["marker-escape", `**${"文".repeat(600)}\\**`],
    ["marker-double-escape", `**${"文".repeat(600)}\\\\**`],
    ["marker-multiline-close", `**a\n${"文".repeat(600)}**`],
    ["marker-multiline-abort", `**a\n${"文".repeat(600)}** tail`],
    ["cont-bold-close", `a\n**${"文".repeat(600)}**`],
    ["cont-bold-newline", `a\n**${"文".repeat(600)}**\nmore`],
    ["cont-bold-abort", `a\n**${"文".repeat(600)}** tail`],
    ["cont-bold-escape", `a\n**${"文".repeat(600)}\\**`],
  ]
  for (const [label, text] of cases) {
    verifyEveryCheckpoint(label, text, fixedChunks(text, 1), {
      sampleEvery: 64,
      alwaysAt: (p) => p.length <= 12 || p.length >= text.length - 12 || (p.length >= 508 && p.length <= 520),
    })
  }
  // Verify exact heading promotion convention (provisional document waits for newline or finish).
  const body = `**${"文".repeat(600)}**`
  const doc = createAnswerDocument()
  const stream = createAnswerMarkdownStream({ streaming: true })
  doc.append(body.slice(0, -2))
  stream.append(body.slice(0, -2))
  doc.append("**")
  const sClosed = stream.append("**")
  assert.equal(doc.snapshot().nodes[0].block.type, "p")
  assert.equal(sClosed.blocks[0].type, "heading")
  assert.equal(sClosed.blocks[0].level, 3)
  assert.equal(stream.append(" x").blocks[0].type, "p")
  doc.finish()
  assert.equal(doc.snapshot().nodes[0].block.type, "heading")
  assert.equal(doc.snapshot().nodes[0].block.level, 3)
})

function verifyExtendedMarkdown() {
  const bold = "**[x](a*b)** ", italic = "*[x](a*b)* "
  for (const [start, piece] of [
    ["", bold], ["", italic], ["", bold + italic], ["", "***[x](a*b)*** "], ["", "`c` " + bold],
    ["# ", bold], ["- ", bold], ["| a | b |\n|---|---|\n| x | ", bold], ["", "[x](a(b)) "], ["", "[a](a) [b](b) [c](c) "],
    [bold, "[x](a) "], ["", bold.trimEnd()], ["", italic.trimEnd() + ", "],
  ]) {
    const doc = createAnswerDocument()
    if (start) doc.append(start)
    for (let i = 0; i < 200; i++) doc.append(piece)
    const work = doc.stats().parsed
    for (let i = 0; i < 200; i++) doc.append(piece)
    assert.ok(doc.stats().parsed <= work * 2.2, `${start}${piece}: ${work} -> ${doc.stats().parsed}`)
    doc.finish()
    assert.deepEqual(plain(doc.snapshot().nodes), plain(parseAnswerDocument(start + piece.repeat(400)).nodes))
  }
  const split = ["a".repeat(520) + " ", "`[x](u) [a](", "` and more"]
  const defaultStream = createAnswerMarkdownStream()
  const doc = createAnswerDocument()
  let blocks
  for (const chunk of split) {
    doc.append(chunk)
    blocks = defaultStream.append(chunk).blocks
  }
  const expected = [{ type: "p", runs: [{ text: split[0] }, { text: "[x](u) [a](", code: true }, { text: " and more" }] }]
  assert.deepEqual(plain(blocks), expected)
  assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), expected)
  for (const options of [{}, { legacyFences: true }, { extendedMarkdown: true }]) {
    verifyEveryCheckpoint("backtick closes code across a hidden link", split.join(""), split, { options })
  }
  const options = { extendedMarkdown: true }
  const random = mulberry32(SEED)
  const cases = JSON.parse(readFileSync("Tests/AnswerMarkdownTests/markdown-cases.json", "utf8"))
  for (const { name, markdown, streaming = false, beforeFinish, blocks, visible, documentOnly } of cases) {
    if (!documentOnly) assert.deepEqual(plain(parseAnswerMarkdown(markdown, { ...options, streaming })), blocks, name)
    const doc = createAnswerDocument()
    const stream = createAnswerMarkdownStream({ ...options, streaming: streaming || !!visible })
    const shown = blocks => blocks[0]?.runs.map(run => run.text).join("") ?? ""
    let update
    let i = 0
    for (const ch of markdown) {
      doc.append(ch)
      update = stream.append(ch)
      if (visible) {
        assert.equal(shown(answerSnapshotBlocks(doc.snapshot())), visible[i], name + " document @" + i)
        if (!documentOnly) assert.equal(shown(update.blocks), visible[i], name + " stream @" + i)
        i++
      }
    }
    if (visible) assert.equal(i, visible.length)
    if (!documentOnly) assert.deepEqual(plain(update.blocks), blocks, name)
    if (beforeFinish) assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), beforeFinish, name)
    if (!streaming) doc.finish()
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), blocks, name)
    verifyEveryCheckpoint(name, markdown, fixedChunks(markdown, 1), { options })
    verifyEveryCheckpoint(name, markdown, randomChunks(markdown, random), { options })
  }
  const mutable = { ...options }
  const changed = createAnswerMarkdownStream(mutable)
  const source = "[x](a(b)c) " + PAD
  changed.append(source)
  mutable.extendedMarkdown = false
  assert.deepEqual(plain(changed.append("a").blocks), plain(parseAnswerMarkdown(source + "a")))
  changed.append("\n\nnext")
  mutable.extendedMarkdown = true
  const edited = source + "a\n\nnew"
  assert.deepEqual(plain(changed.diff(edited).blocks), plain(parseAnswerMarkdown(edited, mutable)))
  const open = "[guide](https://example.com/docs_(v2)/intro"
  const stream = createAnswerMarkdownStream({ ...options, streaming: true })
  stream.append("[guide]")
  for (const ch of open.slice(7)) {
    assert.deepEqual(stream.append(ch).blocks, [{ type: "p", runs: [{ text: "guide" }] }])
  }
  for (const text of [
    `| a |\r\n| --- |\r\n| ${PAD} \`x\\|y\` |\r\n`,
    `# ${PAD}**[site](a(b)c)**`,
    `**[site](${PAD}a*b)**:`,
    `**[site](${PAD}**\n`,
    `${PAD}\n**[site](a*b)**:\nnext`,
    `text **[site](${"a".repeat(550)}*b)** more`,
    `text *[site](${"a".repeat(550)}*b)* more`,
    `\`[x](\` [guide](${PAD}a(b)\\(c)`,
    `${PAD}[]([a](b))`,
    `- ${PAD}*[site](x[y](z))*`,
    `[guide](${PAD}a(b(c)\\)d)e)`,
  ]) {
    verifyEveryCheckpoint("extended open tail", text, fixedChunks(text, 1), { options })
    verifyEveryCheckpoint("extended open tail", text, randomChunks(text, random), { options })
  }
  for (const [text, step] of [
    ["[".repeat(4096), 1],
    ["[a](" + "(".repeat(2048) + ")".repeat(2049), 1],
  ]) {
    const { doc, stream } = measure(text, step, options)
    assert.ok(doc < 250_000 && stream < 250_000, `repeated scans: ${doc}, ${stream}`)
  }
  for (const escape of ["\\(", "\\)"]) {
    for (const step of [1, 2]) {
      const results = [1024, 2048].map(n => measure("[a](" + escape.repeat(n) + ")", step, options))
      assertLinearCurve(escape, results, { maxTopDoc: 250_000, maxTopStream: 250_000, maxRatio: 1.2 })
    }
  }
}

test("intermediate oracle: open table row with pipes, escaped pipes, backticks, spaces, and newlines", () => {
  const cases = [
    ["table-escaped-pipe", `| a | b |\n| --- | --- |\n| 1 | ${"文".repeat(600)}\\|z |`],
    ["table-code-pipe", `| a | b |\n| --- | --- |\n| 1 | \`${"x".repeat(600)}|y\` |`],
    ["table-bold-and-spaces", `| a | b |\n| --- | --- |\n| 1 | **${"文".repeat(580)}**   |   `],
    ["table-newline-next-row", `| a | b |\n| --- | --- |\n| 1 | ${"文".repeat(580)} |\n| 2 | done |`],
    ["table-newline-prose", `| a | b |\n| --- | --- |\n| 1 | ${"文".repeat(580)} |\nafter table`],
    ["table-u2028-u2029", `| a | b |\n| --- | --- |\n| 1 | ${"文".repeat(580)}\u2028x\u2029y |`],
    ["table-crlf", `| a | b |\r\n| --- | --- |\r\n| 1 | ${"文".repeat(580)} |\r\n| 2 | ok |`],
    ["table-no-lead-pipe", `a | b\n--- | ---\n1 | ${"文".repeat(580)} | c\n2 | d`],
  ]
  for (const [label, text] of cases) {
    verifyEveryCheckpoint(label, text, fixedChunks(text, 1), {
      sampleEvery: 64,
      alwaysAt: (p) => p.length <= 36 || p.length >= text.length - 20 || (p.length >= 508 && p.length <= 520),
    })
  }
  // Confirm existing literal-pipe table grammar convention (`\|` and `` `| `` split cells).
  const esc = parseAnswerMarkdown("| a | b |\n| --- | --- |\n| 1 | x\\|y |")[0]
  assert.equal(esc.rows[0].length, 3)
  assert.deepEqual(esc.rows[0][1], [{ text: "x\\" }])
  assert.deepEqual(esc.rows[0][2], [{ text: "y" }])
  const code = parseAnswerMarkdown("| a | b |\n| --- | --- |\n| 1 | `x|y` |")[0]
  assert.equal(code.rows[0].length, 3)
})

test("intermediate oracle: open list items, pipe-to-table promotion, and hold rule", () => {
  const cases = [
    ["list-pipe-stays", `- item\n- ${"文".repeat(580)} | col\n--|--.x\n- next\n`],
    ["list-pipe-promotes", `- item\n- ${"文".repeat(580)} | col\n--|--\n| 1 | 2 |\n`],
    ["ol-pipe-stays", `1. ${"文".repeat(580)} | col\n--|--.x\n`],
    ["list-divider-and-break", `- ${"文".repeat(580)}\n---\n- after\n`],
    ["list-divider-lookalike", `- ${"文".repeat(580)}\n- - -\n- after\n`],
    ["list-star-divider-lookalike", `* ${"文".repeat(580)}\n* * *\n* after\n`],
    ["list-cr-u2028", `- ${"文".repeat(580)}\u2028tail\r\n- two`],
    ["list-continuation", `- ${"文".repeat(580)}\n  cont **bold**`],
  ]
  for (const [label, text] of cases) {
    verifyEveryCheckpoint(label, text, fixedChunks(text, 1), {
      sampleEvery: 64,
      alwaysAt: (p) => p.length <= 16 || p.length >= text.length - 24 || (p.length >= 508 && p.length <= 520),
    })
  }
})

test("intermediate oracle: open link destinations, ref links, and cross-chunk inline markers", () => {
  verifyExtendedMarkdown()
  const cases = [
    ["link-close", `[a](https://${"a".repeat(600)})`],
    ["link-escaped-paren", `[a](https://${"a".repeat(600)}\\))`],
    ["link-newline", `[a](https://${"a".repeat(600)}\nnext`],
    ["link-ref-close", `[doc](ref:doc-${"1".repeat(600)})`],
    ["tick-stars-close", `\`${"a*".repeat(300)}\``],
    ["tick-stars-escaped", `\`${"a*".repeat(300)}\\\`\``],
    ["nested-guard-tick-close", `${PAD}\`a ${"x".repeat(40)}[b ${"*c* ".repeat(40)}\` after`],
    ["nested-guard-link-close", `${PAD}\`a ${"x".repeat(40)}[b ${"*c* ".repeat(40)}](https://example.com) tail`],
    ["bold-brackets-no-span", `${PAD}**${"[x]".repeat(40)}** after`],
    ["bold-ticks-close", `x **${"a`".repeat(300)}**`],
    ["bracket-stars-close", `[${"a*".repeat(300)}](https://example.com)`],
    ["heading-h2-inline", `## ${"文".repeat(580)} **ok** \`c\``],
    ["math-then-close", `x $$${"a*".repeat(300)}$$ done`],
  ]
  for (const [label, text] of cases) {
    verifyEveryCheckpoint(label, text, fixedChunks(text, 1), {
      sampleEvery: 64,
      alwaysAt: (p) => p.length <= 20 || p.length >= text.length - 16 || (p.length >= 508 && p.length <= 520),
    })
  }
  // Confirm existing pending-destination streaming convention.
  const open = `[label](https://${"a".repeat(600)}`
  assert.deepEqual(parseAnswerMarkdown(open, { streaming: true }), [{ type: "p", runs: [{ text: "label" }] }])
  assert.deepEqual(parseAnswerMarkdown(open, { streaming: false }), [{ type: "p", runs: [{ text: open }] }])
})

// ---- Adversarial matrix & end-state equivalence ----

test("adversarial chunk matrix: sizes 1, 7, 64, 1024 and fixed-seed random splits", () => {
  const rand = mulberry32(SEED)
  const inputs = [
    ["escaped-pipes", `| h1 | h2 |\n| --- | --- |\n| ${"a\\|".repeat(220)} | end |`],
    ["cross-chunk-backticks", `${PAD}\`\`\`ts\nconst x = 1\n\`\`\`\n${PAD}\`code **star** [b]\``],
    ["unclosed-link-url", `${PAD}[label](https://example.com/${"seg/".repeat(160)}`],
    ["long-numbers", `9999999999. ${"1234567890".repeat(70)}\n1. ok`],
    ["combining-marks", `${PAD}cafe\u0301*star* e\u0301\u0323**bold** | pipe\u0300|end`],
    ["emoji-zwj-surrogates", `${PAD}👩‍💻 🇫🇷 🚀 𐐀 **👩‍👩‍👧‍👦** \ud800 tail`],
    ["cjk-rtl-mixed", `| عربي | עברית |\n| --- | --- |\n| ${"مرحبا שלום 東京 ".repeat(45)} | **مهم** |`],
    ["rtl-bold-heading", `**${"مرحبا שלום 東京 ".repeat(45)}**`],
    ["rtl-list-pipe", `- ${"مرحبا שלום 東京 ".repeat(45)} | נתון\n--|--\n| 1 | 2 |`],
    ["trailing-backslashes", `${PAD}**${"x".repeat(120)}\\\\** \\`],
    ["mixed-breaks", `**${"a".repeat(300)}\r\n${"b".repeat(300)}**\r\n\u2028ok`],
    ["unclosed-markers-mix", `**${"a".repeat(550)} \`${"b*".repeat(80)} [${"c(".repeat(80)}`],
  ]
  for (const [label, text] of inputs) {
    for (const size of [1, 7, 64, 1024]) {
      verifyEveryCheckpoint(`${label}/s${size}`, text, fixedChunks(text, size), {
        sampleEvery: size === 1 ? 37 : 1,
        alwaysAt: (p) => p.length >= text.length - 8,
      })
    }
    for (let r = 0; r < 3; r++) {
      const chunks = randomChunks(text, rand)
      verifyEveryCheckpoint(`${label}/rand${r}`, text, chunks, { sampleEvery: 1 })
    }
  }
})

test("end-state equivalence across full parse, document snapshot, JSON receiver, and stream patches", () => {
  const rand = mulberry32(SEED + 1)
  const docs = [
    SHAPES.table(700),
    SHAPES.marker(700),
    `${SHAPES.marker(700)}**`,
    SHAPES.contBold(700),
    SHAPES.listUl(700),
    SHAPES.listOl(700),
    SHAPES.openLink(700),
    `${SHAPES.openLink(700)})`,
    SHAPES.tickStars(700),
    SHAPES.headingH1(700),
    SHAPES.plain(700),
    `| a | b |\n| --- | --- |\n| 1 | ${"x".repeat(600)}\\|y |\n\n**${"z".repeat(600)}**\n\n- ${"w".repeat(600)}`,
  ]
  for (const text of docs) {
    for (const size of [1, 7, 64, 1024]) verifyEndState(text, fixedChunks(text, size))
    verifyEndState(text, randomChunks(text, rand))
  }
  // Verify acceptReference call-once guarantee on a context fence adjacent to a long open tail.
  const seen = new Map()
  const acceptReference = (id) => {
    seen.set(id, (seen.get(id) ?? 0) + 1)
    return id.startsWith("doc-")
  }
  const text = `\`\`\`context\ndoc-1\nno-2\ndoc-3\n\`\`\`\n\n**${"文".repeat(700)}`
  const doc = createAnswerDocument({ acceptReference })
  let view = emptyAnswerSnapshot
  for (const ch of fixedChunks(text, 7)) view = applyAnswerChange(view, JSON.parse(JSON.stringify(doc.append(ch))))
  view = applyAnswerChange(view, JSON.parse(JSON.stringify(doc.finish())))
  assert.deepEqual(plain(view), plain(doc.snapshot()))
  assert.equal(doc.snapshot().withheld, 1)
  for (const id of ["doc-1", "no-2", "doc-3"]) assert.equal(seen.get(id), 1, `acceptReference called ${seen.get(id)} times for ${id}`)
})

test("adversarial edits: mid-stream prefix edits and tail-line edits via sync() and diff()", () => {
  const scenarios = [
    ["table", `Intro\n\n| a | b |\n| --- | --- |\n| 1 | ${"文".repeat(700)}`, [
      (t) => `${t} |`,
      (t) => `${t}\\|extra |`,
      (t) => `${t.slice(0, -10)}**bold** |`,
      (t) => t.replace("| --- | --- |", "broken sep"),
      (t) => t.replace("Intro", "Updated intro"),
    ]],
    ["marker", `**${"文".repeat(700)}`, [
      (t) => `${t}**`,
      (t) => `${t}\\**`,
      (t) => `${t}** tail`,
      (t) => `x${t.slice(1)}`,
      (t) => `Lead\n\n${t}**`,
    ]],
    ["cont-bold", `a\n**${"文".repeat(700)}`, [
      (t) => `${t}**`,
      (t) => `${t}\\**`,
      (t) => `a\n\n**${"文".repeat(700)}**`,
    ]],
    ["list", `- one\n- ${"文".repeat(700)}`, [
      (t) => `${t} | pipe\n--|--\n| 1 | 2 |`,
      (t) => t.replace("- one", "1. one"),
      (t) => `${t.slice(0, -50)}**end**`,
    ]],
    ["link", `[a](https://${"a".repeat(700)}`, [
      (t) => `${t})`,
      (t) => `${t}\\))`,
      (t) => t.replace("[a]", "plain"),
    ]],
    ["tick-stars", `\`${"a*".repeat(360)}`, [
      (t) => `${t}\``,
      (t) => `${t}\\\``,
      (t) => t.slice(1),
    ]],
    ["heading", `# ${"文".repeat(700)}`, [
      (t) => `${t}\n\nbody`,
      (t) => `##${t}`,
      (t) => t.slice(2),
    ]],
  ]
  for (const [label, initial, edits] of scenarios) {
    const doc = createAnswerDocument()
    const stream = createAnswerMarkdownStream({ streaming: true })
    let view = emptyAnswerSnapshot
    const patched = []
    for (const ch of fixedChunks(initial, 64)) {
      view = applyAnswerChange(view, JSON.parse(JSON.stringify(doc.append(ch))))
      applyAnswerBlockPatches(patched, stream.append(ch).patches)
    }
    const beforeSnap = doc.snapshot()
    const beforeJson = plain(beforeSnap)
    let cur = initial
    for (let i = 0; i < edits.length; i++) {
      cur = edits[i](initial)
      const change = doc.sync(cur)
      view = applyAnswerChange(view, JSON.parse(JSON.stringify(change)))
      const snap = doc.snapshot()
      const shown = shownLength(cur)
      const expDoc = readAnswerNodes(cur.slice(0, shown).toWellFormed(), false)
      assert.equal(doc.stats().held, cur.length - shown, `${label}/edit${i}: held mismatch`)
      assert.deepEqual(
        plain(snap.nodes).map(({ key, ...rest }) => rest),
        plain(expDoc.nodes).map(({ key, ...rest }) => rest),
        `${label}/edit${i}: doc mismatch`,
      )
      assert.deepEqual(plain(view), plain(snap), `${label}/edit${i}: receiver mismatch`)
      const keys = snap.nodes.map((n) => n.key)
      assert.equal(new Set(keys).size, keys.length, `${label}/edit${i}: duplicate node key`)

      const su = stream.diff(cur)
      applyAnswerBlockPatches(patched, su.patches)
      const expStream = parseAnswerMarkdown(cur, { streaming: true })
      assert.deepEqual(plain(su.blocks), plain(expStream), `${label}/edit${i}: stream diff mismatch`)
      assert.deepEqual(plain(patched), plain(expStream), `${label}/edit${i}: patched stream mismatch`)
    }
    // Old snapshot remains untouched after subsequent sync() calls.
    assert.deepEqual(plain(beforeSnap), beforeJson, `${label}: previous snapshot mutated`)
    // Reopen after finish().
    view = applyAnswerChange(view, JSON.parse(JSON.stringify(doc.finish())))
    const reopened = `${cur}\n\nreopened`
    view = applyAnswerChange(view, JSON.parse(JSON.stringify(doc.sync(reopened))))
    assert.deepEqual(plain(view), plain(doc.snapshot()), `${label}: reopen receiver mismatch`)
    assert.deepEqual(
      plain(doc.snapshot().nodes).map(({ key, ...rest }) => rest),
      plain(readAnswerNodes(reopened.slice(0, shownLength(reopened)).toWellFormed(), false).nodes).map(({ key, ...rest }) => rest),
      `${label}: reopen doc mismatch`,
    )
  }
  // Regression for hidden-destination finish() -> sync(extend) -> finish() (and streaming toggle).
  for (const lead of [
    `${"word ".repeat(110)}[a](https://example.com/${"path/".repeat(12)}`,
    `[x](${"a".repeat(508)}`,
  ]) {
    const doc = createAnswerDocument()
    let view = emptyAnswerSnapshot
    const take = (ch) => { view = applyAnswerChange(view, JSON.parse(JSON.stringify(ch))) }
    take(doc.sync(lead))
    take(doc.finish())
    take(doc.sync(`${lead}rl`))
    take(doc.finish())
    assert.deepEqual(plain(view), plain(doc.snapshot()), "hidden-dest double-finish receiver mismatch")
    assert.deepEqual(
      plain(doc.snapshot().nodes).map(({ key, ...rest }) => rest),
      plain(parseAnswerDocument(`${lead}rl`).nodes).map(({ key, ...rest }) => rest),
      "hidden-dest double-finish doc mismatch",
    )
  }
})

test("lazy unread snapshots remain immutable across bold-line, table-row, list-item, and inline rewinds", () => {
  const cases = [
    ["cont-bold-code-rewind", `Intro\n${"word ".repeat(110)}\n**\`code\` ${"a".repeat(80)}** tail\n`],
    ["cont-bold-heading-rewind", `Intro\n${"word ".repeat(110)}\n**\`code\` ${"a".repeat(80)}**\nnext\n`],
    ["para-bold-rewind", `**${"a".repeat(520)}\`code\` ${"b".repeat(80)}** tail\n`],
    ["table-cell-rewind", `| a | b |\n| --- | --- |\n| 1 | ${"a".repeat(520)} **x** | next |\n| 2 | y |\n`],
    ["list-item-rewind", `- ${"a".repeat(520)} | pipe\n--|--\n| 1 | 2 |\n`],
    ["speculative-inline-rewind", `${PAD}*${"`c` ".repeat(40)}*\n`],
    ["nested-guard-rewind", `${PAD}\`a [b ${"*c* ".repeat(40)}\` after\n`],
    ["link-dest-rewind", `${PAD}[label](https://example.com/${"a".repeat(120)}) after\n`],
  ]
  for (const [label, text] of cases) {
    const doc = createAnswerDocument()
    const stream = createAnswerMarkdownStream({ streaming: true })
    const heldDoc = []
    const heldStream = []
    let prefix = ""
    for (let i = 0; i < text.length; i++) {
      prefix += text[i]
      doc.append(text[i])
      const su = stream.append(text[i])
      // Capture lazy snapshot handles WITHOUT reading `.nodes` or `.blocks` until after the entire input finishes.
      if (i % 13 === 0 || i >= text.length - 20 || (i >= 508 && i <= 540)) {
        heldDoc.push({ prefix, snap: doc.snapshot() })
        heldStream.push({ prefix, update: su })
      }
    }
    doc.finish()
    for (const { prefix: p, snap } of heldDoc) {
      const expected = readAnswerNodes(p.slice(0, shownLength(p)).toWellFormed(), false)
      assert.deepEqual(plain(snap.nodes), plain(expected.nodes), `${label}: lazy doc snapshot mutated at len=${p.length}`)
    }
    for (const { prefix: p, update } of heldStream) {
      const expected = parseAnswerMarkdown(p, { streaming: true })
      assert.deepEqual(plain(update.blocks), plain(expected), `${label}: lazy stream update mutated at len=${p.length}`)
    }
  }
})

test("negative controls: assertions catch mutated oracle, tampered receiver, and quadratic work", () => {
  // Positive control: valid input passes.
  verifyEndState(`**${"a".repeat(600)}**`, fixedChunks(`**${"a".repeat(600)}**`, 17))

  // Negative control 1: corrupted oracles passed through verifyEveryCheckpoint must fail the harness itself.
  const text = `| a | b |\n| --- | --- |\n| 1 | ${"a".repeat(600)} |`
  assert.throws(() => verifyEveryCheckpoint("bad-stream-oracle", text, fixedChunks(text, 64), {
    streamOracle: (prefix, opts) => {
      const out = plain(parseAnswerMarkdown(prefix, { streaming: true, ...opts }))
      if (out[0]?.type === "table") out[0].rows[0][1][0].text += "!"
      return out
    },
  }), { name: "AssertionError" })
  assert.throws(() => verifyEveryCheckpoint("bad-doc-oracle", text, fixedChunks(text, 64), {
    docOracle: (shownText, opts) => {
      const out = readAnswerNodes(shownText, false, opts)
      const nodes = plain(out.nodes)
      if (nodes[0]?.block?.type === "table") nodes[0].block.rows[0][1][0].text += "!"
      return { ...out, nodes }
    },
  }), { name: "AssertionError" })
  assert.throws(() => verifyEveryCheckpoint("bad-hold-oracle", text, fixedChunks(text, 64), {
    holdOracle: (prefix) => Math.max(0, shownLength(prefix) - 1),
  }), { name: "AssertionError" })

  // Negative control 2: tampered receiver snapshot must fail equality against sender snapshot.
  const doc = createAnswerDocument()
  let view = emptyAnswerSnapshot
  for (const ch of fixedChunks(text, 64)) view = applyAnswerChange(view, JSON.parse(JSON.stringify(doc.append(ch))))
  view = applyAnswerChange(view, JSON.parse(JSON.stringify(doc.finish())))
  const tampered = plain(view)
  tampered.nodes[0].block.rows[0][0][0].text = "wrong"
  assert.throws(() => assert.deepEqual(tampered, plain(doc.snapshot())), { name: "AssertionError" })

  // Negative control 3: simulated quadratic curve must fail assertLinearCurve.
  assert.throws(
    () => assertLinearCurve("synthetic-quadratic", [
      { len: 4096, doc: 8_400_000, stream: 8_400_000 },
      { len: 8192, doc: 33_600_000, stream: 33_600_000 },
    ], { maxTopDoc: 1_000_000, maxTopStream: 1_000_000, maxRatio: 2.2, maxMarginal: 32 }),
    { name: "AssertionError" },
  )

  // Negative control 4: receiver rejects a skipped revision gap.
  const d2 = createAnswerDocument()
  d2.append("hello")
  const c2 = d2.append(" world")
  assert.throws(() => applyAnswerChange(emptyAnswerSnapshot, JSON.parse(JSON.stringify(c2))), (err) => err?.code === "gap")
})

test("fixed-seed minimal trace helper shrinks deterministically and sees zero correctness divergences", () => {
  // Confirm deterministic shortest failure trace on a synthetic bug.
  const sample = "abcdefg"
  const hit = firstFailurePrefix(sample, fixedChunks(sample, 1), (p) => (p.includes("de") ? "saw de" : null))
  assert.deepEqual(hit, { step: 4, prefixLen: 5, chunk: "e", reason: "saw de", trace: ["a", "b", "c", "d", "e"] })

  // Seeded open-tail fuzzing (40 inputs padded past SMALL=512).
  const rand = mulberry32(SEED + 42)
  const heads = ["**", "a\n**", "- ", "1. ", "# ", "## ", "> ", "`", "[", "[a](https://", "| a | b |\n| --- | --- |\n| 1 | "]
  const tails = ["*", "**", "**:", "\\**", "|", "\\|", "`", "``", ")", "\\)", "]", "](", " ", "\n", "\r\n", "文", "a", "👩‍💻", "مرحبا", "e\u0301", "--|--"]
  const pick = (arr) => arr[Math.floor(rand() * arr.length)]
  for (let i = 0; i < 40; i++) {
    const bodyLen = SMALL + 10 + Math.floor(rand() * 200)
    const filler = pick(["文", "a", "a*", "a(", "a\\|"])
    let suffix = ""
    for (let k = 0; k < 8; k++) suffix += pick(tails)
    const text = pick(heads) + filler.repeat(Math.ceil(bodyLen / filler.length)).slice(0, bodyLen) + suffix
    const chunks = randomChunks(text, rand)
    const doc = createAnswerDocument()
    const stream = createAnswerMarkdownStream({ streaming: true })
    const failure = firstFailurePrefix(text, chunks, (prefix, taken, step) => {
      doc.append(taken[step])
      const su = stream.append(taken[step])
      const shown = shownLength(prefix)
      if (doc.stats().held !== prefix.length - shown) return `held=${doc.stats().held} != ${prefix.length - shown}`
      const expD = readAnswerNodes(prefix.slice(0, shown).toWellFormed(), false)
      if (JSON.stringify(plain(doc.snapshot().nodes)) !== JSON.stringify(plain(expD.nodes))) return "doc node mismatch"
      const expS = parseAnswerMarkdown(prefix, { streaming: true })
      if (JSON.stringify(plain(su.blocks)) !== JSON.stringify(plain(expS))) return "stream block mismatch"
      return null
    })
    assert.equal(failure, null, `seed=${SEED + 42} case=${i}: ${JSON.stringify(failure)}`)
  }
})
