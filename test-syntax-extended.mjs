// The five extended syntax rules: bold and italic, one-line formulas, tilde fences, empty list items, and bare addresses.
// Each shared case says if a rule must act (positive) or must leave the text alone (negative).
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { test } from "node:test"
import assert from "node:assert/strict"
import { readAnswerNodes } from "./dist/answer-document.js"
import { shownLength } from "./scripts/hold-oracle.mjs"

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
const ACTIVE_GROUPS = ALL_GROUPS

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
      let prefix = ""
      for (const ch of entry.markdown) {
        update = stream.append(ch)
        prefix += ch
        if (entry.noLiveLink) {
          assert.deepEqual(plain(update.blocks), plain(parseAnswerMarkdown(prefix, { extendedMarkdown: true, streaming })), entry.name)
        }
      }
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
    if (entry.allCuts) {
      const expected = plain(parseAnswerDocument(text).nodes)
      for (let cut = 1; cut < text.length; cut++) {
        const doc = createAnswerDocument()
        doc.append(text.slice(0, cut))
        doc.append(text.slice(cut))
        doc.finish()
        assert.deepEqual(plain(doc.snapshot().nodes), expected, `${entry.name} cut=${cut}`)
      }
    }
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
        if (entry.noLiveLink) {
          assert.ok(!view.nodes.some(({ block }) => block.runs?.some(run => run.link)), entry.name)
        }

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
          if (entry.noLiveLink) assert.ok(!su.blocks.some(block => block.runs?.some(run => run.link)), entry.name)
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

// ADDRESS_FUZZ=1 runs 20 batches of 5,000. Keep the same seeds for the small daily sample.
test("bare addresses at inline checkpoints agree with full reads and writer round trips", () => {
  const boundaries = /[\p{White_Space}\p{Cc}，。；：！？、（）「」]/u
  const escaped = Array.from(" \t\r\n\u00a0\u2003\0\x7f\x85\u200b\u202e\ufeff。，“’@:/?#.()[]{}<>*_`$|\\hHxa0中😀")
  for (let batch = 0; batch < 20; batch++) {
    let seed = 424242 + batch
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
    const pick = values => values[Math.floor(random() * values.length)]
    for (let n = 0; n < (process.env.ADDRESS_FUZZ === "1" ? 5000 : 5); n++) {
      const label = `batch=${batch} case=${n}`
      const a = pick(["http://", "https://", "HTTPS://"]) +
        pick(["a.example", "x.example:8080", "b.example", "c.example", "例.example", "a.example@b.example", "a%40b"]) +
        pick(["", "", "/", "/资料", "/p/", "/a(b)", "?q=x", "#here", "/a("])
      const b = "https://b.example" + pick(["", "/z", "/資料", "/("])
      const mark = pick(["", "*", "**", "***", ""])
      const prefix = "x".repeat(299 + Math.floor(random() * 901)) + pick(["a", "7", "中", " "])
      const escape = "\\" + pick(escaped)
      const explicit = `[${b}](${b})`
      const source = prefix + pick([
        a, a + escape + b, escape + b, a + escape + b, mark + a + mark, a + "*" + b + "*",
        a + "[txt](#)" + b, a + "[txt](a b)" + b,
        a + pick(["\t", "\r", " ", "。", "，", ",", "@", "/", "\\", "\x85"]) + b,
        a + String.fromCharCode(pick([173, 8203, 8207, 8238, 8288, 8292, 8294, 8297, 65279])) + "@b.example/z",
        "](" + a + " " + b, "](" + a + "**x** " + b,
        a + "**x**" + b, explicit + "[z " + a, mark + a + mark + ":8080/p",
        a + pick(["*", "`", "]", "。", ")", "”"]).repeat(1 + Math.floor(random() * 10)), a,
      ]) + pick(["", ".", ")", ".’", " text", "!", " @x", ""])
      const nodes = parseAnswerDocument(source).nodes
      assert.deepEqual(parseAnswerDocument(api.writeAnswerMarkdown(nodes)).nodes, nodes, label)
      const runs = nodes.flatMap(node => node.block.runs)
      const visible = runs.map(run => run.text).join("")
      let at = 0
      for (const run of runs) {
        if (run.href === run.text && !(source.includes(explicit) && at === visible.indexOf(b))) {
          const before = visible.slice(0, at).split(boundaries).at(-1)
          let address = visible.slice(at).split(boundaries)[0]
          let extra = address.split(")").length - address.split("(").length
          while (/[.,;:!?'"’”>\]}]$/.test(address) || (address.endsWith(")") && extra-- > 0)) address = address.slice(0, -1)
          assert.doesNotMatch(before, /(?<!\w)https?:\/\//i, label)
          assert.equal(new URL(address).href, new URL(run.href).href, label)
        }
        at += run.text.length
      }
      const modes = [false, true].map(extendedMarkdown => ({ streaming: true, extendedMarkdown }))
      const expected = new Map()
      function check(parts) {
        const doc = createAnswerDocument()
        const streams = modes.map(options => createAnswerMarkdownStream(options))
        let end = 0
        for (const part of parts) {
          end += part.length
          if (!expected.has(end)) {
            const text = source.slice(0, end)
            const full = readAnswerNodes(text.slice(0, shownLength(text)), false)
            expected.set(end, { ...full, blocks: modes.map(options => parseAnswerMarkdown(text, options)) })
          }
          const full = expected.get(end)
          const where = label + " at " + end + " after " + (end - part.length)
          doc.append(part)
          const snapshot = doc.snapshot()
          assert.deepEqual(snapshot.nodes, full.nodes, where)
          assert.equal(snapshot.withheld, full.withheld, where)
          streams.forEach((stream, i) => assert.deepEqual(stream.append(part).blocks, full.blocks[i], where + " stream " + i))
        }
        doc.finish()
        assert.deepEqual(doc.snapshot().nodes, nodes, label)
      }
      // Two units of lookbehind, the scheme and the first host characters.
      for (let cut = prefix.length - 2; cut <= prefix.length + 11 && cut < source.length; cut++) {
        check([source.slice(0, cut), source.slice(cut)])
      }
      for (let k = 0; k < 5; k++) {
        const parts = []
        for (let i = 0; i < source.length;) {
          const end = i + 1 + Math.floor(random() * (source.length / 2))
          parts.push(source.slice(i, end))
          i = end
        }
        check(parts)
      }
    }
  }
})
