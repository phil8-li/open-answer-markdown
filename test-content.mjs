import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { performance } from "node:perf_hooks"
import { parseAnswerMarkdown } from "./dist/index.js"
import {
  answerListDepths,
  readAnswerContent,
  readAnswerInline,
  readTaskItem,
} from "./dist/answer-content.js"

const CASES = JSON.parse(readFileSync("Tests/AnswerMarkdownTests/content-cases.json", "utf8"))

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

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

test("shared content-cases.json has at least 80 cases", () => {
  assert.ok(CASES.length >= 80, `expected >= 80 cases, got ${CASES.length}`)
})

for (const entry of CASES) {
  test(`content case: ${entry.name}`, () => {
    if (entry.reader === "content") {
      const block = deepFreeze(structuredClone(entry.block))
      const actual = readAnswerContent(block)
      assert.deepEqual(actual, entry.expected)
    } else if (entry.reader === "inline") {
      const runs = deepFreeze(structuredClone(entry.runs))
      const accept = Array.isArray(entry.accept)
        ? (id) => entry.accept.includes(id)
        : undefined
      const actual = readAnswerInline(runs, accept)
      assert.deepEqual(actual, entry.expected)
      const joinedIn = runs.map((r) => r.text).join("")
      const joinedOut = actual.map((item) => item.run.text).join("")
      assert.equal(joinedOut, joinedIn)
    } else if (entry.reader === "task") {
      const item = deepFreeze(structuredClone(entry.item))
      const actual = readTaskItem(item)
      assert.deepEqual(actual, entry.expected)
    } else if (entry.reader === "depths") {
      const indents = deepFreeze([...entry.indents])
      const actual = answerListDepths(indents)
      assert.deepEqual(actual, entry.expected)
    } else {
      assert.fail(`Unknown reader: ${entry.reader}`)
    }
  })
}

test("readAnswerInline is lossless and pure across 5,000 generated documents", () => {
  const rand = mulberry32(0xc0a7e47)
  const pick = (arr) => arr[Math.floor(rand() * arr.length)]
  const pieces = [
    "plain",
    "[1]",
    "[42]",
    "[999]",
    "[1000]",
    "[^a]",
    "[^ref_1-b]",
    "\\[1]",
    "\\\\[2]",
    "\\[^x]",
    "\\\\[^y]",
    "$$x*y$$",
    "\\(a+b\\)",
    "\\[c*d\\]",
    "🚀",
    "café",
    "cafe\u0301",
    "[1]\u0301",
    "[[3]]",
    "**bold [1]**",
    "*ital [^z]*",
    "`[1]`",
    "[link [2]](https://example.com)",
    "[ref](ref:doc-1)",
  ]
  const blockMakers = [
    () => `> [!${pick(["NOTE", "tip", "WARNING", "INFO"])}] ${pick(pieces)} ${pick(pieces)}`,
    () => `[^1]: ${pick(pieces)}\n[^2]: ${pick(pieces)}`,
    () => `- ${pick(["[ ] ", "[x] ", "[X] ", ""])}${pick(pieces)} ${pick(pieces)}`,
    () => `${pick(pieces)} ${pick(pieces)} ${pick(pieces)}`,
    () => `\`\`\`diff\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-${pick(pieces)}\n+${pick(pieces)}\n\`\`\``,
    () => `\`\`\`math\n${pick(pieces)}\n\`\`\``,
    () => `\`\`\`embed\nid: e-${Math.floor(rand() * 100)}\nkind: ui.card\ntitle: ${pick(pieces)}\n\`\`\``,
  ]
  const acceptEven = (id) => id.length % 2 === 1

  for (let i = 0; i < 5000; i++) {
    const count = 1 + Math.floor(rand() * 3)
    const parts = []
    for (let b = 0; b < count; b++) parts.push(pick(blockMakers)())
    const md = parts.join("\n\n")
    const blocks = parseAnswerMarkdown(md, { streaming: i % 2 === 0 })
    deepFreeze(blocks)
    for (const block of blocks) {
      readAnswerContent(block)
      const runLists = []
      if (block.type === "p" || block.type === "heading" || block.type === "quote") {
        runLists.push(block.runs)
      } else if (block.type === "list") {
        for (const item of block.items) {
          readTaskItem(item)
          runLists.push(item)
        }
      } else if (block.type === "table") {
        for (const cell of block.header) runLists.push(cell)
        for (const row of block.rows) for (const cell of row) runLists.push(cell)
      }
      for (const runs of runLists) {
        const expected = runs.map((r) => r.text).join("")
        for (const accept of [undefined, acceptEven]) {
          const items = readAnswerInline(runs, accept)
          const actual = items.map((item) => item.run.text).join("")
          assert.equal(actual, expected)
        }
      }
    }
  }
})

test("readAnswerInline does not merge two formulas in one v1 paragraph", () => {
  const cases = [
    ["$$a$$ and $$b$$", []],
    ["\\(a\\) and \\(b\\)", []],
    ["\\[x\\] was shown in [1], and so was \\[y\\]", ["1"]],
    ["$$5 to $$6 per unit [2], or 7$$", ["2"]],
  ]
  for (const [text, expectedCitationIds] of cases) {
    const [block] = parseAnswerMarkdown(text)
    assert.equal(block.type, "p")
    const items = readAnswerInline(block.runs)
    assert.equal(
      items.some((item) => item.kind === "math"),
      false,
      `unexpected math item for ${JSON.stringify(text)}: ${JSON.stringify(items)}`,
    )
    const citationIds = items.filter((item) => item.kind === "citation").map((item) => item.id)
    assert.deepEqual(citationIds, expectedCitationIds)
    assert.equal(items.map((item) => item.run.text).join(""), block.runs.map((r) => r.text).join(""))
  }
})

test("readAnswerInline swallows throwing accept callback and stays lossless", () => {
  const runs = deepFreeze([{ text: "Before [1] and [^a] after" }])
  const actual = readAnswerInline(runs, () => {
    throw new Error("boom")
  })
  assert.deepEqual(actual, [{ kind: "run", run: { text: "Before [1] and [^a] after" } }])
})

test("hostile inputs (50,000 brackets and 1 MB diff) finish under 50 ms", () => {
  const brackets = deepFreeze([{ text: "[".repeat(50_000) + "[1]" }])
  const carets = deepFreeze([{ text: "[^a".repeat(20_000) + "[^ok]" }])
  const slashes = deepFreeze([{ text: "\\".repeat(50_000) + "[1]" }])

  const diffChunk = "+added line with payload 0123456789abcdef\n-removed line with payload 0123456789abcdef\n context line\n"
  const diffText = diffChunk.repeat(Math.ceil((1024 * 1024) / diffChunk.length))
  const diffBlock = deepFreeze({ type: "code", lang: "diff", text: diffText })

  // Warmup once
  readAnswerInline([{ text: "[".repeat(1000) }])
  readAnswerContent({ type: "code", lang: "diff", text: diffChunk.repeat(10) })

  const bestMs = (fn) => {
    let best = Infinity
    for (let i = 0; i < 5; i++) {
      const t = performance.now()
      fn()
      const elapsed = performance.now() - t
      if (elapsed < best) best = elapsed
    }
    return best
  }

  let r1, r2, r3
  const tInline = bestMs(() => {
    r1 = readAnswerInline(brackets)
    r2 = readAnswerInline(carets)
    r3 = readAnswerInline(slashes)
  })
  assert.equal(r1.map((x) => x.run.text).join(""), brackets[0].text)
  assert.equal(r2.map((x) => x.run.text).join(""), carets[0].text)
  assert.equal(r3.map((x) => x.run.text).join(""), slashes[0].text)
  assert.ok(tInline < 50, `hostile inline scan best took ${tInline.toFixed(2)} ms (>= 50 ms)`)

  let diff
  const tDiff = bestMs(() => {
    diff = readAnswerContent(diffBlock)
  })
  assert.equal(diff?.kind, "diff")
  assert.ok(diff.lines.length > 20_000)
  assert.ok(tDiff < 50, `1 MB diff best took ${tDiff.toFixed(2)} ms (>= 50 ms)`)
})
