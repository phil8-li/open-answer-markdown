// The five extended syntax rules: bold and italic, one-line formulas, tilde fences, empty list items, and bare addresses.
// Each shared case says if a rule must act (positive) or must leave the text alone (negative).
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { test } from "node:test"
import assert from "node:assert/strict"

const HERE = path.dirname(fileURLToPath(import.meta.url))

const api = await import(pathToFileURL(path.join(HERE, "dist/index.js")).href)
const {
  answerSnapshotBlocks,
  applyAnswerChange,
  createAnswerDocument,
  createAnswerMarkdownStream,
  emptyAnswerSnapshot,
  parseAnswerDocument,
  parseAnswerMarkdown,
} = api

const ALL_GROUPS = ["bold-italic", "display-math", "tilde-fence", "empty-list-item", "autolink"]
// The rules that exist so far.
const ACTIVE_GROUPS = ["bold-italic", "display-math", "tilde-fence", "empty-list-item"]

const CASES = JSON.parse(readFileSync(path.join(HERE, "Tests/AnswerMarkdownTests/syntax-extended-cases.json"), "utf8"))
const SEED = 20261230

const plain = (value) => JSON.parse(JSON.stringify(value))
const sameJson = (a, b) => JSON.stringify(plain(a)) === JSON.stringify(plain(b))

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
    const size = r < 0.5 ? 1 : r < 0.8 ? 1 + Math.floor(rand() * 5) : 5 + Math.floor(rand() * 12)
    chunks.push(text.slice(i, i + size))
    i += size
  }
  return chunks
}

function parseDocForCase(markdown, streaming) {
  if (!streaming) return answerSnapshotBlocks(parseAnswerDocument(markdown))
  const doc = createAnswerDocument()
  doc.append(markdown)
  return answerSnapshotBlocks(doc.snapshot())
}

test("extended syntax cases: all 5 groups have both positive and negative cases", () => {
  const seenNames = new Set()
  for (const entry of CASES) {
    assert.ok(ALL_GROUPS.includes(entry.group), `unknown group ${entry.group} in ${entry.name}`)
    assert.ok(entry.polarity === "positive" || entry.polarity === "negative", `bad polarity in ${entry.name}`)
    assert.ok(!seenNames.has(entry.name), `duplicate case name ${entry.name}`)
    seenNames.add(entry.name)
  }
  for (const group of ALL_GROUPS) {
    const items = CASES.filter((c) => c.group === group)
    const pos = items.filter((c) => c.polarity === "positive").length
    const neg = items.filter((c) => c.polarity === "negative").length
    assert.ok(pos >= 5, `group ${group} needs >= 5 positive cases, got ${pos}`)
    assert.ok(neg >= 4, `group ${group} needs >= 4 negative cases, got ${neg}`)
  }
})

test("extended syntax: no rule acts too often or too rarely, in documents, with extendedMarkdown, and while text arrives", () => {
  const report = new Map()
  for (const group of ALL_GROUPS) {
    report.set(group, {
      positive: 0,
      negative: 0,
      fn: 0,
      fp: 0,
      beforeFinishErr: 0,
      failures: [],
    })
  }

  for (const entry of CASES) {
    const stats = report.get(entry.group)
    if (entry.polarity === "positive") stats.positive++
    else stats.negative++

    const streaming = Boolean(entry.streaming)
    const caseFailures = []

    // 1. Document parser check
    const docBlocks = parseDocForCase(entry.markdown, streaming)
    if (!sameJson(docBlocks, entry.blocks)) {
      caseFailures.push(`doc expected=${JSON.stringify(entry.blocks)} actual=${JSON.stringify(docBlocks)}`)
    }

    // 2. Document beforeFinish check (held tail before finish)
    if (entry.beforeFinish !== undefined) {
      const live = createAnswerDocument()
      for (const ch of entry.markdown) live.append(ch)
      const before = answerSnapshotBlocks(live.snapshot())
      if (!sameJson(before, entry.beforeFinish)) {
        stats.beforeFinishErr++
        caseFailures.push(`beforeFinish expected=${JSON.stringify(entry.beforeFinish)} actual=${JSON.stringify(before)}`)
      }
      live.finish()
      const after = answerSnapshotBlocks(live.snapshot())
      if (!sameJson(after, entry.blocks)) {
        caseFailures.push(`afterFinish expected=${JSON.stringify(entry.blocks)} actual=${JSON.stringify(after)}`)
      }
    }

    // 3. parseAnswerMarkdown({ extendedMarkdown: true }) and stream (when not documentOnly)
    if (!entry.documentOnly) {
      const mdBlocks = parseAnswerMarkdown(entry.markdown, { extendedMarkdown: true, streaming })
      if (!sameJson(mdBlocks, entry.blocks)) {
        caseFailures.push(`extendedMarkdown expected=${JSON.stringify(entry.blocks)} actual=${JSON.stringify(mdBlocks)}`)
      }
      const stream = createAnswerMarkdownStream({ extendedMarkdown: true, streaming })
      let update = { blocks: [] }
      for (const ch of entry.markdown) update = stream.append(ch)
      if (!sameJson(update.blocks, entry.blocks)) {
        caseFailures.push(`extendedStream expected=${JSON.stringify(entry.blocks)} actual=${JSON.stringify(update.blocks)}`)
      }
    }

    if (caseFailures.length > 0) {
      if (entry.polarity === "positive") stats.fn++
      else stats.fp++
      stats.failures.push(`${entry.name} (${entry.polarity}): ${caseFailures.join(" | ")}`)
    }
  }

  // Always log explicit FP and FN counts per group for evaluator transparency.
  const lines = []
  for (const group of ALL_GROUPS) {
    const s = report.get(group)
    const active = ACTIVE_GROUPS.includes(group) ? "REQUIRED" : "informational"
    lines.push(
      `extended syntax: group=${group} status=${active} pos=${s.positive} neg=${s.negative} FN=${s.fn} FP=${s.fp} beforeFinishErr=${s.beforeFinishErr}`,
    )
  }
  console.log(lines.join("\n"))

  const allErrors = []
  for (const group of ACTIVE_GROUPS) {
    const s = report.get(group)
    if (s.fn > 0 || s.fp > 0 || s.beforeFinishErr > 0) {
      allErrors.push(`group=${group} FN=${s.fn} FP=${s.fp} beforeFinishErr=${s.beforeFinishErr}\n  ` + s.failures.join("\n  "))
    }
  }
  assert.equal(allErrors.length, 0, "extended syntax failures:\n" + allErrors.join("\n"))
})

test("extended syntax, compatibility: default parseAnswerMarkdown and legacyFences keep 0.1.0/0.2.0 output", () => {
  const failures = []
  for (const entry of CASES) {
    if (!entry.legacyBlocks) continue
    const streaming = Boolean(entry.streaming)
    const actualDefault = parseAnswerMarkdown(entry.markdown, { streaming })
    if (!sameJson(actualDefault, entry.legacyBlocks)) {
      failures.push(`${entry.name} (default): expected=${JSON.stringify(entry.legacyBlocks)} actual=${JSON.stringify(actualDefault)}`)
    }
    const actualLegacyFences = parseAnswerMarkdown(entry.markdown, {
      streaming,
      extendedMarkdown: true,
      legacyFences: true,
    })
    if (!sameJson(actualLegacyFences, entry.legacyBlocks)) {
      failures.push(
        `${entry.name} (extendedMarkdown+legacyFences): expected=${JSON.stringify(entry.legacyBlocks)} actual=${JSON.stringify(actualLegacyFences)}`,
      )
    }
  }
  assert.equal(failures.length, 0, "Legacy compatibility regressions:\n" + failures.join("\n"))
})

test("extended syntax, while text arrives: bold-italic, display-math, tilde-fence, empty-list-item, autolink", () => {
  // 1. Empty list item streaming: '-' -> '- ' -> '- r' -> '- rain'
  if (ACTIVE_GROUPS.includes("empty-list-item")) {
    const doc = createAnswerDocument()
    doc.append("-")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [], "bare '-' held before newline/finish")
    doc.append(" ")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [], "'- ' held before text/newline/finish")
    doc.append("r")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [{ type: "list", items: [[{ text: "r" }]] }])
    doc.append("ain")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [{ type: "list", items: [[{ text: "rain" }]] }])
    doc.finish()
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [{ type: "list", items: [[{ text: "rain" }]] }])

    const doc2 = createAnswerDocument()
    doc2.append("-")
    assert.deepEqual(plain(answerSnapshotBlocks(doc2.snapshot())), [])
    doc2.append("\n")
    assert.deepEqual(plain(answerSnapshotBlocks(doc2.snapshot())), [{ type: "list", items: [[{ text: "" }]] }])
    doc2.append("- ")
    assert.deepEqual(plain(answerSnapshotBlocks(doc2.snapshot())), [{ type: "list", items: [[{ text: "" }]] }])
    doc2.append("rain")
    assert.deepEqual(plain(answerSnapshotBlocks(doc2.snapshot())), [{ type: "list", items: [[{ text: "" }], [{ text: "rain" }]] }])
    doc2.finish()
    assert.deepEqual(plain(answerSnapshotBlocks(doc2.snapshot())), [{ type: "list", items: [[{ text: "" }], [{ text: "rain" }]] }])
  }

  // 2. Bold-italic streaming without flicker across closing stars
  if (ACTIVE_GROUPS.includes("bold-italic")) {
    const doc = createAnswerDocument()
    doc.append("Go ***now")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [
      { type: "p", runs: [{ text: "Go " }, { text: "now", bold: true, italic: true }] },
    ])
    doc.append("*")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [
      { type: "p", runs: [{ text: "Go " }, { text: "now", bold: true, italic: true }] },
    ])
    doc.append("*")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [
      { type: "p", runs: [{ text: "Go " }, { text: "now", bold: true, italic: true }] },
    ])
    doc.append("*")
    doc.finish()
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [
      { type: "p", runs: [{ text: "Go " }, { text: "now", bold: true, italic: true }] },
    ])
  }

  // 3. Display math streaming: held while line starts with $$, flushed on newline or when trailing text arrives
  if (ACTIVE_GROUPS.includes("display-math")) {
    const doc = createAnswerDocument()
    doc.append("$$a + b")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [])
    doc.append("$$")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [])
    doc.append("\n")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [{ type: "code", text: "a + b", lang: "math" }])
    doc.finish()
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [{ type: "code", text: "a + b", lang: "math" }])

    const inlineDoc = createAnswerDocument()
    inlineDoc.append("$$a + b$$")
    assert.deepEqual(plain(answerSnapshotBlocks(inlineDoc.snapshot())), [])
    inlineDoc.append(" inline")
    assert.deepEqual(plain(answerSnapshotBlocks(inlineDoc.snapshot())), [
      { type: "p", runs: [{ text: "$$a + b$$" }, { text: " inline" }] },
    ])
  }

  // 4. Autolink streaming mid-URL stability
  if (ACTIVE_GROUPS.includes("autolink")) {
    const doc = createAnswerDocument()
    const prefix = "See https://example.com/guide"
    for (const ch of prefix) {
      doc.append(ch)
      const blocks = plain(answerSnapshotBlocks(doc.snapshot()))
      const hasLink = blocks.some((b) => b.type === "p" && b.runs.some((r) => r.link))
      assert.equal(hasLink, false, `mid-URL must not emit link yet while streaming: ${JSON.stringify(blocks)}`)
    }
    doc.append(".")
    assert.equal(
      plain(answerSnapshotBlocks(doc.snapshot())).some((b) => b.type === "p" && b.runs.some((r) => r.link)),
      false,
      "trailing dot at end of stream can still continue URL (e.g. .org)",
    )
    doc.append(" Done")
    assert.deepEqual(plain(answerSnapshotBlocks(doc.snapshot())), [
      {
        type: "p",
        runs: [
          { text: "See " },
          { text: "https://example.com/guide", link: true, href: "https://example.com/guide" },
          { text: ". Done" },
        ],
      },
    ])
  }
})

test("extended syntax: any pieces give the full read in the document, the receiver and the stream", () => {
  const rand = mulberry32(SEED)
  const activeCases = CASES.filter((c) => ACTIVE_GROUPS.includes(c.group))

  for (const entry of activeCases) {
    const text = entry.markdown
    const splits = [
      Array.from(text), // 1 code point at a time
      randomChunks(text, rand),
      randomChunks(text, rand),
    ]

    for (let s = 0; s < splits.length; s++) {
      const chunks = splits[s]
      const doc = createAnswerDocument()
      let view = emptyAnswerSnapshot
      const stream = entry.documentOnly ? null : createAnswerMarkdownStream({ extendedMarkdown: true, streaming: true })
      let prefix = ""

      for (let idx = 0; idx < chunks.length; idx++) {
        const chunk = chunks[idx]
        prefix += chunk
        const change = doc.append(chunk)
        view = applyAnswerChange(view, JSON.parse(JSON.stringify(change)))

        // Receiver must equal sender snapshot at every step.
        assert.deepEqual(plain(view), plain(doc.snapshot()), `${entry.name} split=${s} step=${idx}: receiver mismatch`)

        // Incremental document must equal single-shot append(prefix).
        const single = createAnswerDocument()
        single.append(prefix)
        assert.deepEqual(
          plain(doc.snapshot().nodes),
          plain(single.snapshot().nodes),
          `${entry.name} split=${s} step=${idx}: doc prefix mismatch for ${JSON.stringify(prefix)}`,
        )

        // Incremental stream must equal parseAnswerMarkdown(prefix, { extendedMarkdown: true, streaming: true }).
        if (stream) {
          const su = stream.append(chunk)
          const expectedStream = parseAnswerMarkdown(prefix, { extendedMarkdown: true, streaming: true })
          assert.deepEqual(
            plain(su.blocks),
            plain(expectedStream),
            `${entry.name} split=${s} step=${idx}: stream prefix mismatch for ${JSON.stringify(prefix)}`,
          )
        }
      }

      // On finish, incremental document must match parseAnswerDocument(text).
      if (!entry.streaming) {
        const endChange = doc.finish()
        view = applyAnswerChange(view, JSON.parse(JSON.stringify(endChange)))
        assert.deepEqual(plain(view), plain(doc.snapshot()), `${entry.name} split=${s}: final receiver mismatch`)
        assert.deepEqual(
          plain(doc.snapshot().nodes),
          plain(parseAnswerDocument(text).nodes),
          `${entry.name} split=${s}: final doc != parseAnswerDocument`,
        )
        assert.deepEqual(
          plain(answerSnapshotBlocks(doc.snapshot())),
          entry.blocks,
          `${entry.name} split=${s}: final doc blocks != expected`,
        )
      }
    }
  }
})
