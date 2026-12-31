import { test } from "node:test"
import assert from "node:assert/strict"
import { pathToFileURL } from "node:url"
import { join } from "node:path"
import {
  createAnswerDocument,
  createAnswerMarkdownStream,
  parseAnswerDocument,
  parseAnswerMarkdown,
} from "./dist/index.js"
import {
  advance,
  isAnswerContextReference,
  newState,
} from "./dist/answer-engine.js"

const plain = (value) => JSON.parse(JSON.stringify(value))
const rep = (pattern, n) => pattern.repeat(Math.ceil(n / pattern.length)).slice(0, n)

const SIZES = [4096, 8192, 16384, 32768, 65536]
const MAX_DOUBLING = 2.3
// Any linear 64 KB run finishes well under 1 second; 15 s catches cubic blowups cleanly.
const MAX_SINGLE_SIZE_MS = 15_000

const DOC_GRAMMAR = {
  streaming: true,
  ranges: false,
  legacyFences: false,
  extended: true,
  accept: isAnswerContextReference,
  fences: undefined,
  document: true,
}

const STREAM_GRAMMAR = {
  streaming: true,
  ranges: false,
  legacyFences: false,
  extended: false,
  accept: isAnswerContextReference,
  fences: undefined,
  document: false,
}

/**
 * The adversarial input families from docs/LIMITS.md#costs-that-still-grow.
 * Each entry lists the modes where it must scale linearly and a closing suffix
 * to verify that rewind/healing stays exact when the open construct terminates.
 */
const ADVERSARIAL_CASES = [
  {
    id: "01-repeated-bracket-a",
    make: (n) => rep("[a", n),
    modes: ["doc", "stream"],
    closer: "](https://example.com) end",
  },
  {
    id: "02-unclosed-bold-repeated-bracket-x",
    make: (n) => "**" + rep("[x] ", n),
    modes: ["doc", "stream"],
    closer: "** end",
  },
  {
    id: "03-unclosed-bold-repeated-escaped-star",
    make: (n) => "**" + rep("a\\* ", n),
    modes: ["doc", "stream"],
    closer: "** end",
  },
  {
    id: "04-unclosed-backtick-repeated-star",
    make: (n) => "`" + rep("*", n),
    modes: ["doc", "stream"],
    closer: "` after",
  },
  {
    id: "05-unclosed-bracket-repeated-star",
    make: (n) => "[" + rep("*", n),
    modes: ["doc", "stream"],
    closer: "](https://example.com) after",
  },
  {
    id: "06-unclosed-backtick-repeated-dollar",
    make: (n) => "`" + rep("$", n),
    modes: ["doc", "stream"],
    closer: "` after",
  },
  {
    id: "07a-open-link-dest-repeated-star",
    make: (n) => "[x](https://" + rep("*", n),
    modes: ["doc", "stream"],
    closer: ") after",
  },
  {
    id: "07b-open-link-dest-repeated-backtick",
    make: (n) => "[x](https://" + rep("`", n),
    modes: ["doc", "stream"],
    closer: ") after",
  },
  {
    id: "07c-open-link-dest-repeated-dollar",
    make: (n) => "[x](https://" + rep("$", n),
    modes: ["doc", "stream"],
    closer: ") after",
  },
  {
    id: "07d-open-link-dest-repeated-backslash",
    make: (n) => "[x](https://" + rep("\\", n),
    modes: ["doc", "stream"],
    closer: "a) after",
  },
  {
    id: "08-paragraph-then-list-item",
    make: (n) => "intro\n- " + "文".repeat(n),
    modes: ["doc", "stream"],
    closer: " **done**\n- next",
  },
  {
    id: "09-text-after-table-row-before-pipe",
    make: (n) => "| a | b |\n| --- | --- |\n| 1 | 2 |\n" + "文".repeat(n),
    modes: ["doc", "stream"],
    closer: " | cell\nnext",
  },
  {
    id: "10-bare-hash-newline-then-text",
    make: (n) => "#\n" + "文".repeat(n),
    modes: ["doc", "stream"],
    closer: " **end**\n\nbody",
  },
  {
    id: "11a-trailing-spaces-paragraph",
    make: (n) => "abc" + " ".repeat(n),
    modes: ["doc", "stream"],
    closer: "tail\nnext",
  },
  {
    id: "11b-trailing-spaces-list-item",
    make: (n) => "- abc" + " ".repeat(n),
    modes: ["doc", "stream"],
    closer: "tail\n- next",
  },
  {
    id: "11c-trailing-spaces-table-row",
    make: (n) => "| a | b |\n| --- | --- |\n| 1 | abc" + " ".repeat(n),
    modes: ["doc", "stream"],
    closer: "tail |",
  },
  {
    id: "11d-trailing-spaces-heading",
    make: (n) => "# abc" + " ".repeat(n),
    modes: ["doc", "stream"],
    closer: "tail\n\nbody",
  },
  // Syntax that only documents have.
  {
    id: "12-unclosed-bold-italic-repeated-escaped-star",
    make: (n) => "***" + rep("a\\* ", n),
    modes: ["doc"],
    closer: "*** end",
  },
  {
    id: "13-formula-line-after-paragraph",
    make: (n) => "intro\n$$" + rep("a ", n),
    modes: ["doc"],
    closer: "$$\nend",
  },
  {
    id: "14-long-bare-address",
    make: (n) => "https://a.b/" + rep("c", n),
    modes: ["doc"],
    closer: ". end",
  },
  {
    id: "15-bare-address-repeated-dollar",
    make: (n) => "https://a.b/" + rep("$", n),
    modes: ["doc"],
    closer: " end",
  },
  {
    id: "16-unclosed-bracket-repeated-address",
    make: (n) => "[" + rep("https://a.b ", n),
    modes: ["doc"],
    closer: "](https://example.com) end",
  },
  {
    id: "17-lone-star-repeated-address",
    make: (n) => "2*3 " + rep("https://a.b ", n),
    modes: ["doc"],
    closer: "x* end",
  },
  {
    id: "18-bare-address-separate-dollars",
    make: (n) => "https://a.b/" + rep("a$b", n),
    modes: ["doc"],
    closer: "$x$$ end",
  },
  {
    id: "19-bare-address-separate-dollars-in-a-cell",
    make: (n) => "| a | b |\n| --- | --- |\n| https://a.b/" + rep("a$b", n),
    modes: ["doc"],
    closer: "$$x$$ | end |\nnext",
  },
  {
    id: "20-unclosed-bold-repeated-label-end",
    make: (n) => "**" + rep("](", n),
    modes: ["doc", "stream"],
    closer: "a** end",
  },
  {
    id: "21-unclosed-backtick-repeated-label-end",
    make: (n) => "`" + rep("](", n),
    modes: ["doc", "stream"],
    closer: "` after",
  },
  {
    id: "22-unclosed-bold-repeated-formula-start",
    make: (n) => "**" + rep("\\(", n),
    modes: ["doc", "stream"],
    closer: "x\\) a** end",
  },
  {
    id: "23-bold-link-with-star-then-links",
    make: (n) => "**[x](a*b)** " + rep("[x](y) ", n),
    modes: ["doc", "stream"],
    closer: "** end",
  },
  {
    id: "24-open-formula-repeated-link",
    make: (n) => "\\(" + rep("[x](y) ", n),
    modes: ["doc"],
    closer: "\\) end",
  },
  {
    id: "25-repeated-star-and-bracket",
    make: (n) => "see " + rep("*[", n),
    modes: ["doc", "stream"],
    closer: "a](https://example.com)* end",
  },
  {
    id: "26-unicode-address",
    make: (n) => "https://example.org/" + rep("资料", n),
    modes: ["doc"],
    closer: "。下一句",
  },
  {
    id: "27-open-authority",
    make: (n) => "https://example.org*" + rep("team", n),
    modes: ["doc"],
    closer: "@host.example/path",
  },
  {
    id: "28-interrupted-authority",
    make: (n) => "https://example.org" + rep("*a", n),
    modes: ["doc"],
    closer: "@host.example/path",
  },
  // Lines of marks or digits, and marks after a complete link or label.
  {
    id: "29-dashes-after-text",
    make: (n) => "intro\n" + rep("-", n),
    modes: ["doc", "stream"],
    closer: " - x\nend",
  },
  {
    id: "30-stars-after-text",
    make: (n) => "intro\n" + rep("*", n),
    modes: ["doc", "stream"],
    closer: " * x** end",
  },
  {
    id: "31-underscores-after-text",
    make: (n) => "intro\n" + rep("_", n),
    modes: ["doc", "stream"],
    closer: " _\t_ end",
  },
  {
    id: "32-spaced-divider-after-text",
    make: (n) => "intro\n" + rep("- ", n),
    modes: ["doc", "stream"],
    closer: "-x\nend",
  },
  {
    id: "33-backticks-after-text",
    make: (n) => "intro\n" + rep("`", n),
    modes: ["doc", "stream"],
    closer: "js\ncode\n",
  },
  {
    id: "34-tildes-after-text",
    make: (n) => "intro\n" + rep("~", n),
    modes: ["doc", "stream"],
    closer: " a ~ end",
  },
  {
    id: "35-backticks-in-a-fence",
    make: (n) => "```\ncode\n" + rep("`", n),
    modes: ["doc", "stream"],
    closer: " x\nmore",
  },
  {
    id: "36-tildes-in-a-fence",
    make: (n) => "~~~js\ncode\n" + rep("~", n),
    modes: ["doc", "stream"],
    closer: " \nafter",
  },
  {
    id: "37-only-digits",
    make: (n) => rep("1", n),
    modes: ["doc", "stream"],
    closer: ". item\n2. next",
  },
  {
    id: "38-digits-after-text",
    make: (n) => "intro\n" + rep("1", n),
    modes: ["doc", "stream"],
    closer: ") item",
  },
  {
    id: "39-digits-then-text",
    make: (n) => "intro\n" + rep("1", n),
    modes: ["doc", "stream"],
    closer: " a.b) c\nend",
  },
  {
    id: "40-bold-label-repeated-label-end",
    make: (n) => "**[" + rep("](", n),
    modes: ["doc", "stream"],
    closer: "x](y)** end",
  },
  {
    id: "41-italic-link-with-star-repeated-parenthesis",
    make: (n) => "*[a](b*" + rep(")", n),
    modes: ["doc", "stream"],
    closer: "* end*",
  },
  {
    id: "42-formula-start-in-a-cell",
    make: (n) => "| a | b |\n| --- | --- |\n| " + rep("\\(", n),
    modes: ["doc", "stream"],
    closer: "x\\| y\\) | end |\nnext",
  },
  {
    id: "43-callout-repeated-star-and-bracket",
    make: (n) => "[!NOTE]" + rep("*[", n),
    modes: ["doc", "stream"],
    closer: "a](https://example.com)* end",
  },
  {
    id: "44-quote-callout-repeated-star-and-bracket",
    make: (n) => "> [!NOTE] " + rep("*[", n),
    modes: ["doc", "stream"],
    closer: "a]* end\nnext",
  },
  {
    id: "45-bold-label-repeated-star",
    make: (n) => "**[" + rep("*", n),
    modes: ["doc", "stream"],
    closer: "a](b)** end",
  },
  {
    id: "46-bold-link-with-star-then-stars",
    make: (n) => "**[x](a*b)** " + rep("*", n),
    modes: ["doc", "stream"],
    closer: "y** end",
  },
  {
    id: "47-italic-link-with-star-then-stars",
    make: (n) => "*[x](a*b)* " + rep("*", n),
    modes: ["doc", "stream"],
    closer: "y* end",
  },
  {
    id: "48-bold-link-with-star-then-backticks",
    make: (n) => "**[x](a*b)** " + rep("`", n),
    modes: ["doc"],
    closer: "y` *z* `[u](v) end",
  },
  {
    id: "49-bold-link-with-star-then-brackets",
    make: (n) => "**[x](a*b)** " + rep("[a", n),
    modes: ["doc"],
    closer: "](https://example.com) end",
  },
  {
    id: "50-repeated-backtick-and-open-link",
    make: (n) => rep("`[x](y ", n),
    modes: ["doc"],
    closer: "z) ` end",
  },
  {
    id: "51-repeated-empty-label",
    make: (n) => rep("[]", n),
    modes: ["doc", "stream"],
    closer: "(x) [y](z) end",
  },
]

function measurePublicParsed(text, mode, label) {
  const t0 = performance.now()
  if (mode === "doc") {
    const doc = createAnswerDocument()
    for (let i = 0; i < text.length; i++) {
      if ((i & 255) === 0 && performance.now() - t0 > MAX_SINGLE_SIZE_MS) {
        assert.fail(`${label} [doc] exceeded ${MAX_SINGLE_SIZE_MS} ms at i=${i}/${text.length} (superlinear/cubic wall time)`)
      }
      doc.append(text[i])
    }
    const parsedBeforeFinish = doc.stats().parsed
    // Compare open (before finish) snapshot against one-shot document append
    const whole = createAnswerDocument()
    whole.append(text)
    assert.deepEqual(
      plain(doc.snapshot().nodes),
      plain(whole.snapshot().nodes),
      `${label} [doc] open snapshot diverged from one-shot document`,
    )
    doc.finish()
    assert.deepEqual(
      plain(doc.snapshot().nodes),
      plain(parseAnswerDocument(text).nodes),
      `${label} [doc] finished snapshot diverged from parseAnswerDocument`,
    )
    return { parsed: parsedBeforeFinish, ms: performance.now() - t0 }
  }

  const stream = createAnswerMarkdownStream({ streaming: true })
  let last = { blocks: [] }
  for (let i = 0; i < text.length; i++) {
    if ((i & 255) === 0 && performance.now() - t0 > MAX_SINGLE_SIZE_MS) {
      assert.fail(`${label} [stream] exceeded ${MAX_SINGLE_SIZE_MS} ms at i=${i}/${text.length} (superlinear/cubic wall time)`)
    }
    last = stream.append(text[i])
  }
  assert.deepEqual(
    plain(last.blocks),
    plain(parseAnswerMarkdown(text, { streaming: true })),
    `${label} [stream] blocks diverged from parseAnswerMarkdown({ streaming: true })`,
  )
  return { parsed: stream.stats().reparsedChars, ms: performance.now() - t0 }
}

function measureEngineWorkAndCopied(text, mode, label) {
  const g = mode === "doc" ? DOC_GRAMMAR : STREAM_GRAMMAR
  let state = newState(g)
  let work = 0
  let copied = 0
  const t0 = performance.now()
  for (let i = 0; i < text.length; i++) {
    if ((i & 255) === 0 && performance.now() - t0 > MAX_SINGLE_SIZE_MS) {
      assert.fail(`${label} [${mode}/engine] exceeded ${MAX_SINGLE_SIZE_MS} ms at i=${i}/${text.length}`)
    }
    const step = advance(state, text[i], g)
    assert.equal(
      typeof step.copied === "number" && Number.isFinite(step.copied) && step.copied >= 0,
      true,
      `${label} [${mode}/engine]: Step.copied must be a finite non-negative number (got ${String(step.copied)})`,
    )
    work += step.work
    copied += step.copied
    state = step.state
  }
  assert.ok(copied > 0, `${label} [${mode}/engine]: copied counter was 0 across ${text.length} chars (not instrumented?)`)
  return { work, copied, ms: performance.now() - t0 }
}

// ---- 1. Public parsed / reparsedChars <= 2.3x per doubling up to 64 KB + AST equality ----

for (const entry of ADVERSARIAL_CASES) {
  test(`limits-parsed (${entry.id}): <= ${MAX_DOUBLING}x per doubling from 4K to 64K and exact AST`, () => {
    for (const mode of entry.modes) {
      const results = []
      for (const n of SIZES) {
        const text = entry.make(n)
        const r = measurePublicParsed(text, mode, `${entry.id}@${n}`)
        results.push({ n, ...r })
        if (results.length >= 2) {
          const prev = results[results.length - 2]
          const ratio = r.parsed / prev.parsed
          assert.ok(
            ratio <= MAX_DOUBLING,
            `${entry.id} [${mode}]: parsed grew ${ratio.toFixed(3)}x from ${prev.n} (${prev.parsed}) to ${n} (${r.parsed}), limit ${MAX_DOUBLING}x`,
          )
        }
      }
    }
  })
}

// ---- 2. Internal engine copied <= 2.3x per doubling up to 64 KB ----

for (const entry of ADVERSARIAL_CASES) {
  test(`limits-copied (${entry.id}): <= ${MAX_DOUBLING}x per doubling from 4K to 64K`, () => {
    for (const mode of entry.modes) {
      const results = []
      for (const n of SIZES) {
        const text = entry.make(n)
        const r = measureEngineWorkAndCopied(text, mode, `${entry.id}@${n}`)
        results.push({ n, ...r })
        if (results.length >= 2) {
          const prev = results[results.length - 2]
          const workRatio = r.work / prev.work
          const copyRatio = r.copied / prev.copied
          assert.ok(
            workRatio <= MAX_DOUBLING,
            `${entry.id} [${mode}]: engine work grew ${workRatio.toFixed(3)}x from ${prev.n} (${prev.work}) to ${n} (${r.work}), limit ${MAX_DOUBLING}x`,
          )
          assert.ok(
            copyRatio <= MAX_DOUBLING,
            `${entry.id} [${mode}]: engine copied grew ${copyRatio.toFixed(3)}x from ${prev.n} (${prev.copied}) to ${n} (${r.copied}), limit ${MAX_DOUBLING}x`,
          )
        }
      }
    }
  })
}

// ---- 3. Rewind & closing AST correctness after 4K adversarial prefix ----

test("adversarial rewind correctness: closing each 4K open construct matches full parse at every step", () => {
  for (const entry of ADVERSARIAL_CASES) {
    const prefix = entry.make(4096)
    const doc = createAnswerDocument()
    const stream = createAnswerMarkdownStream({ streaming: true })
    for (let i = 0; i < prefix.length; i += 64) {
      const chunk = prefix.slice(i, i + 64)
      doc.append(chunk)
      stream.append(chunk)
    }
    let full = prefix
    for (const ch of entry.closer) {
      full += ch
      doc.append(ch)
      const su = stream.append(ch)
      const whole = createAnswerDocument()
      whole.append(full)
      assert.deepEqual(
        plain(doc.snapshot().nodes),
        plain(whole.snapshot().nodes),
        `${entry.id}: doc mismatch during closer at ${JSON.stringify(entry.closer)}`,
      )
      assert.deepEqual(
        plain(su.blocks),
        plain(parseAnswerMarkdown(full, { streaming: true })),
        `${entry.id}: stream mismatch during closer at ${JSON.stringify(entry.closer)}`,
      )
    }
    doc.finish()
    assert.deepEqual(
      plain(doc.snapshot().nodes),
      plain(parseAnswerDocument(full).nodes),
      `${entry.id}: doc finish mismatch after closer`,
    )
  }
})

// ---- 4. Plain-text control & optional paired AB/BA overhead guard (<= 10% slower) ----

test("normal plain-text linear scaling and paired <= 10% overhead guard when ANSWER_MARKDOWN_BASELINE is set", async (t) => {
  const makePlain = (n) =>
    "Morning forecast: mild breeze, clear skies over the harbor, and dry trails until dusk. ".repeat(Math.ceil(n / 85)).slice(0, n)

  for (const mode of ["doc", "stream"]) {
    const results = []
    for (const n of SIZES) {
      const text = makePlain(n)
      const pub = measurePublicParsed(text, mode, `plain@${n}`)
      const eng = measureEngineWorkAndCopied(text, mode, `plain@${n}`)
      results.push({ n, parsed: pub.parsed, copied: eng.copied })
      if (results.length >= 2) {
        const prev = results[results.length - 2]
        assert.ok(pub.parsed / prev.parsed <= MAX_DOUBLING, `plain [${mode}] parsed ratio > ${MAX_DOUBLING}`)
        assert.ok(eng.copied / prev.copied <= MAX_DOUBLING, `plain [${mode}] copied ratio > ${MAX_DOUBLING}`)
      }
    }
  }

  const before = process.env.ANSWER_MARKDOWN_BASELINE
  if (!before) return

  const entry = before.endsWith(".js") ? before : join(before, "dist", "index.js")
  const beforeApi = await import(pathToFileURL(entry).href)
  if (!beforeApi.createAnswerDocument) return t.diagnostic("ANSWER_MARKDOWN_BASELINE has no documents, so there is nothing to compare")
  const afterApi = { createAnswerDocument, createAnswerMarkdownStream }
  const text64k = makePlain(65536)
  const quantile = (arr, p) => [...arr].sort((a, b) => a - b)[Math.ceil(p * arr.length) - 1]

  for (const step of [1, 8, 64]) {
    const chunks = []
    for (let i = 0; i < text64k.length; i += step) chunks.push(text64k.slice(i, i + step))
    for (const mode of ["doc", "stream"]) {
      const samples = [[], []]
      for (let round = -6; round < 30; round++) {
        const order = round & 1 ? [0, 1] : [1, 0]
        for (const side of order) {
          const api = side === 0 ? beforeApi : afterApi
          const inst = mode === "doc" ? api.createAnswerDocument() : api.createAnswerMarkdownStream({ streaming: true })
          const t0 = performance.now()
          for (let i = 0; i < chunks.length; i++) inst.append(chunks[i])
          const elapsed = performance.now() - t0
          if (round >= 0) samples[side].push(elapsed)
        }
      }
      const beforeMed = quantile(samples[0], 0.5)
      const afterMed = quantile(samples[1], 0.5)
      const ratio = afterMed / beforeMed
      assert.ok(
        ratio <= 1.1,
        `plain text step=${step} [${mode}]: median slowed by ${((ratio - 1) * 100).toFixed(1)}% (${beforeMed.toFixed(2)} ms -> ${afterMed.toFixed(2)} ms, limit <= 10%)`,
      )
    }
  }
})

// ---- 5. Regression tests for edge cases in short form, open cache, hold buffer and dividers ----

test("regression: bare heading markers with CRLF, U+2028 and U+2029 match full parse in document and stream modes", () => {
  const prose = "Morning forecast: clear skies over the harbor. ".repeat(14)
  for (const hashes of ["#", "##", "###"]) {
    for (const sep of ["\r\n", "\u2028\n", "\u2029\n"]) {
      const full = hashes + sep + prose
      const expected = plain(parseAnswerDocument(full).nodes)
      assert.equal(expected[0].block.type, "heading")
      assert.equal(expected[0].block.level, hashes.length)

      // One-shot document append + finish
      const docOne = createAnswerDocument()
      docOne.append(full)
      docOne.finish()
      assert.deepEqual(plain(docOne.snapshot().nodes), expected, `one-shot doc ${hashes} ${JSON.stringify(sep)}`)

      // Piece-by-piece document append + finish
      const docPiece = createAnswerDocument()
      for (let i = 0; i < full.length; i += 3) docPiece.append(full.slice(i, i + 3))
      docPiece.finish()
      assert.deepEqual(plain(docPiece.snapshot().nodes), expected, `piece doc ${hashes} ${JSON.stringify(sep)}`)

      // Document sync + finish
      const docSync = createAnswerDocument()
      docSync.sync(full)
      docSync.finish()
      assert.deepEqual(plain(docSync.snapshot().nodes), expected, `sync doc ${hashes} ${JSON.stringify(sep)}`)

      // Stream mode (one-shot and in pieces)
      const streamOne = createAnswerMarkdownStream({ streaming: true })
      assert.deepEqual(plain(streamOne.append(full).blocks), plain(parseAnswerMarkdown(full, { streaming: true })))
      const streamPiece = createAnswerMarkdownStream({ streaming: true })
      for (let i = 0; i < full.length; i += 5) streamPiece.append(full.slice(i, i + 5))
      assert.deepEqual(plain(streamPiece.push(full)), plain(parseAnswerMarkdown(full, { streaming: true })))
    }

    // Line break inside body stays a paragraph.
    const withBreak = `${hashes}\n${prose}\u2028tail`
    const doc = createAnswerDocument()
    for (let i = 0; i < withBreak.length; i += 7) doc.append(withBreak.slice(i, i + 7))
    doc.finish()
    assert.deepEqual(plain(doc.snapshot().nodes), plain(parseAnswerDocument(withBreak).nodes))
    assert.equal(doc.snapshot().nodes[0].block.type, "p")
  }
})

test("regression: ordinary text before repeated backticks, backslashes and dollars preserves parity across blocks", () => {
  const inputs = [
    { name: "para-backticks", text: "word ".repeat(120) + "`".repeat(160) + " tail" },
    { name: "para-backslashes", text: "word ".repeat(120) + "\\".repeat(120) + "*tail*" },
    { name: "para-dollars", text: "word ".repeat(120) + "$".repeat(120) + " tail" },
    { name: "list-backticks", text: "- " + "word ".repeat(120) + "`".repeat(100) + " x" },
    { name: "quote-backticks", text: "> " + "word ".repeat(120) + "`".repeat(100) + " x" },
    { name: "heading-backticks", text: "# " + "word ".repeat(120) + "`".repeat(100) + " x" },
    { name: "table-backticks", text: "| a | b |\n|---|---|\n| " + "word ".repeat(120) + "`".repeat(100) + " |" },
  ]
  for (const { name, text } of inputs) {
    const doc = createAnswerDocument()
    const ext = createAnswerMarkdownStream({ streaming: true, extendedMarkdown: true })
    const raw = createAnswerMarkdownStream({ streaming: true, extendedMarkdown: false })
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      doc.append(ch)
      const extBlocks = ext.append(ch).blocks
      const rawBlocks = raw.append(ch).blocks
      if (i >= 590) {
        const prefix = text.slice(0, i + 1)
        const fresh = createAnswerDocument()
        fresh.append(prefix)
        assert.deepEqual(plain(doc.snapshot().nodes), plain(fresh.snapshot().nodes), `${name} [doc] open@${i}`)
        assert.deepEqual(plain(extBlocks), plain(parseAnswerMarkdown(prefix, { streaming: true, extendedMarkdown: true })), `${name} [ext] open@${i}`)
        assert.deepEqual(plain(rawBlocks), plain(parseAnswerMarkdown(prefix, { streaming: true, extendedMarkdown: false })), `${name} [stream] open@${i}`)
      }
    }
    doc.finish()
    assert.deepEqual(plain(doc.snapshot().nodes), plain(parseAnswerDocument(text).nodes), `${name} [doc] finish`)
  }

  // Linear scaling when ordinary text precedes a long run of backticks.
  let prev = null
  for (const n of SIZES) {
    const text = "word ".repeat(120) + "`".repeat(n)
    const eng = measureEngineWorkAndCopied(text, "doc", `word-ticks@${n}`)
    if (prev !== null) {
      assert.ok(eng.work / prev.work <= MAX_DOUBLING, `word+backticks work ratio ${(eng.work / prev.work).toFixed(3)}x > ${MAX_DOUBLING}x`)
      assert.ok(eng.copied / prev.copied <= MAX_DOUBLING, `word+backticks copied ratio ${(eng.copied / prev.copied).toFixed(3)}x > ${MAX_DOUBLING}x`)
    }
    prev = eng
  }
})

test("regression: mixed-whitespace divider pieces match full parse with extendedMarkdown on and off", () => {
  const cases = [
    ["---", "\t-"],
    ["---", "\u00a0-"],
    ["---\t", "-"],
    ["---", " - \t -"],
    ["---", "-\t", "-"],
    ["***", "\t*"],
    ["___", "\u00a0_"],
  ]
  for (const extendedMarkdown of [false, true]) {
    for (const pieces of cases) {
      const stream = createAnswerMarkdownStream({ streaming: true, extendedMarkdown })
      const doc = createAnswerDocument()
      let full = ""
      for (const piece of pieces) {
        full += piece
        const got = stream.append(piece).blocks
        const want = parseAnswerMarkdown(full, { streaming: true, extendedMarkdown })
        assert.deepEqual(plain(got), plain(want), `stream ext=${extendedMarkdown} pieces=${JSON.stringify(pieces)} full=${JSON.stringify(full)}`)
        doc.append(piece)
        const fresh = createAnswerDocument()
        fresh.append(full)
        assert.deepEqual(plain(doc.snapshot().nodes), plain(fresh.snapshot().nodes), `doc pieces=${JSON.stringify(pieces)}`)
      }
      doc.finish()
      assert.deepEqual(plain(doc.snapshot().nodes), plain(parseAnswerDocument(full).nodes))
    }
  }
})

test("regression: open formulas and hidden link destinations after markers match full parse on every step", () => {
  const inputs = [
    { name: "bracket-backslash-heading", text: "##\n*a1\nx\n" + "[]\\[".repeat(170) },
    { name: "bracket-backslash-para", text: "*a1 x " + "[]\\[".repeat(100) },
    { name: "unclosed-star-code-dest", text: " *a **b " + "`[a](".repeat(170) + "`[a]*" },
    { name: "unclosed-star-math-dest", text: "$$`](`]()\\)\\(](\\$$$\\)$$$\\" + "$$$\\)".repeat(110) + ")*[\\[ \\)]\\])($](*" },
    { name: "nested-paren-protected-dest", text: "[a `[b](` [c]((x)" + "a".repeat(550) + ")" },
  ]
  for (const { name, text } of inputs) {
    const doc = createAnswerDocument()
    const ext = createAnswerMarkdownStream({ streaming: true, extendedMarkdown: true })
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      doc.append(ch)
      const extBlocks = ext.append(ch).blocks
      if (i >= 500 || i === text.length - 1) {
        const prefix = text.slice(0, i + 1)
        const fresh = createAnswerDocument()
        fresh.append(prefix)
        assert.deepEqual(plain(doc.snapshot().nodes), plain(fresh.snapshot().nodes), `${name} [doc] open@${i}`)
        assert.deepEqual(plain(extBlocks), plain(parseAnswerMarkdown(prefix, { streaming: true, extendedMarkdown: true })), `${name} [ext] open@${i}`)
      }
    }
    doc.finish()
    assert.deepEqual(plain(doc.snapshot().nodes), plain(parseAnswerDocument(text).nodes), `${name} [doc] finish`)
  }
})

test("regression: hold buffer stays linear in copied units for long lines starting with hold markers", () => {
  const holdCases = [
    { id: "04-backtick-star", make: (n) => "`" + "*".repeat(n) },
    { id: "06-backtick-dollar", make: (n) => "`" + "$".repeat(n) },
    { id: "08-para-then-dash", make: (n) => "Intro line\n- " + "a".repeat(n) },
    { id: "11b-dash-spaces", make: (n) => "- item" + " ".repeat(n) },
    { id: "11c-pipe-spaces", make: (n) => "| a | b |\n|---|---|\n| c |" + " ".repeat(n) },
    { id: "hold-colon-line", make: (n) => ":" + "a".repeat(n) },
    { id: "hold-dollar-line", make: (n) => "$" + "a".repeat(n) },
    { id: "hold-backslash-line", make: (n) => "\\" + "a".repeat(n) },
    { id: "hold-kept-single-header-spaces", make: (n) => "| a |" + " ".repeat(n) },
  ]
  for (const entry of holdCases) {
    let prev = null
    for (const n of SIZES) {
      const text = entry.make(n)
      const eng = measureEngineWorkAndCopied(text, "doc", `${entry.id}@${n}`)
      if (prev !== null) {
        const ratio = eng.copied / prev
        assert.ok(ratio <= MAX_DOUBLING, `${entry.id} hold copied ratio ${ratio.toFixed(3)}x > ${MAX_DOUBLING}x at ${n}`)
      }
      prev = eng.copied
    }
  }
})

test("parsed work doubles with the suffix after a rejected host and formula", () => {
  const work = [1024, 2048, 4096].map(n => {
    const doc = createAnswerDocument()
    doc.append("https://a.example$$x$$")
    for (const ch of rep(")a", n)) doc.append(ch)
    return doc.stats().parsed
  })
  console.log("parsed units at 1024, 2048, 4096:", work.join(", "))
  assert.ok(work.slice(1).every((value, i) => value <= MAX_DOUBLING * work[i]), work.join(", "))
})

test("pending address suffixes and repeated schemes take linear work", (t) => {
  // parsed counts a full read once. Count the scanner's single-unit tests too,
  // so a loop over every remaining suffix cannot hide inside that read.
  const scans = [1024, 2048, 4096].map(n => {
    const testUnit = RegExp.prototype.test
    let units = 0
    const probe = t.mock.method(RegExp.prototype, "test", function (value) {
      if (value?.length === 1) units++
      return testUnit.call(this, value)
    })
    try {
      parseAnswerDocument(rep("http://a/", n) + "*")
    } finally {
      probe.mock.restore()
    }
    assert.ok(units >= n)
    return units
  })
  assert.ok(scans.slice(1).every((value, i) => value <= MAX_DOUBLING * scans[i]), scans.join(", "))
  for (const suffix of ["]", "。", ")", "*", "”", "http://a/", "[]"]) {
    const work = [1024, 2048, 4096].map(n => {
      const doc = createAnswerDocument()
      const repeated = suffix.startsWith("http")
      const start = suffix === "[]" ? "See [https://a.example" : "https://a.example"
      const source = repeated ? rep(suffix, n) + "*" : start + suffix.at(-1).repeat(n)
      for (const unit of source) doc.append(unit)
      const whole = createAnswerDocument()
      whole.append(source)
      assert.deepEqual(doc.snapshot().nodes, whole.snapshot().nodes)
      doc.finish()
      assert.deepEqual(doc.snapshot().nodes, parseAnswerDocument(source).nodes)
      return doc.stats().parsed
    })
    assert.ok(work.slice(1).every((value, i) => value <= MAX_DOUBLING * work[i]), suffix + work)
  }
})

// Each start with its repeated marks, and then each way to go on. The marks are long enough for a checkpoint and a short form.
test("lines of marks, digits and marks after a link equal a full read after each character, with each end", () => {
  const starts = [
    ["intro\n", "-"], ["intro\n", "* "], ["- item\n", "_"], ["intro\n", "`"], ["| a |\n|---|\n| b |\n", "~"], ["```\ncode\n", "`"],
    ["~~~options\nA\n", "~"], ["", "1"], ["intro\n", "7"], ["- item\n", "0"], ["**[", "]("], ["*[a](b*", ")"], ["| a |\n|---|\n| ", "\\("],
    ["| a |\n|---|\n| x ", "a\\"], ["> [!NOTE]", "*["], ["**[", "*"], ["**[x](a*b)** ", "*"], ["*[x](a*b)* ", "`"], ["- **[x](a*b)** ", "[a"], ["", "`[x](y "],
    ["x ", "\\"],
  ]
  const ends = ["\n\nend", " a\nend", ". a) b", "`c` [d](e) f", "*g* **h**", "](i) *j", "\t- k", "$$l$$ \\) | m", "\\| n\n", "\r\n- o\r\n"]
  const grammars = [{ streaming: true }, { streaming: true, extendedMarkdown: true }]
  for (const [start, unit] of starts) {
    const base = start + rep(unit, 700)
    for (const end of ends) {
      const doc = createAnswerDocument()
      const streams = grammars.map((options) => createAnswerMarkdownStream(options))
      // The hold rule hides the first 1,024 units of some lines, so a long piece comes first.
      const full = base + rep(unit, 400) + rep(unit, 30) + end
      let text = ""
      const add = (piece) => {
        text += piece
        const label = `${JSON.stringify(start + unit)} + ${JSON.stringify(end)} at ${text.length}`
        doc.append(piece)
        const whole = createAnswerDocument()
        whole.append(text)
        assert.deepEqual(plain(doc.snapshot().nodes), plain(whole.snapshot().nodes), label)
        streams.forEach((stream, i) => assert.deepEqual(plain(stream.append(piece).blocks), plain(parseAnswerMarkdown(text, grammars[i])), label))
      }
      add(base)
      add(rep(unit, 400))
      for (const char of full.slice(text.length)) add(char)
      doc.finish()
      assert.deepEqual(plain(doc.snapshot().nodes), plain(parseAnswerDocument(full).nodes))
      // A longer text after the end goes on from the state before it.
      doc.sync(full + "x")
      const longer = createAnswerDocument()
      longer.append(full + "x")
      assert.deepEqual(plain(doc.snapshot().nodes), plain(longer.snapshot().nodes))
    }
  }
})

test("regression: the empty run after a complete span stays when only stars follow an open label", () => {
  for (const start of ["**[*[", "x **[**[", "- a **[**["]) {
    const doc = createAnswerDocument()
    let text = ""
    for (const char of start + "*".repeat(600)) {
      text += char
      doc.append(char)
      if (text.length < 60) continue
      const whole = createAnswerDocument()
      whole.append(text)
      assert.deepEqual(plain(doc.snapshot().nodes), plain(whole.snapshot().nodes), `${start} at ${text.length}`)
    }
  }
})
