import { test } from "node:test"
import assert from "node:assert/strict"
import {
  createAnswerMarkdownStream,
  parseAnswerMarkdown,
  validateAnswerBlocks,
} from "./dist/index.js"
import { generateParityCorpus } from "./scripts/generate-corpus.mjs"

const EACH = Number(process.env.CORPUS_EACH || 3000)
if (!Number.isInteger(EACH) || EACH < 1) {
  throw new Error(`CORPUS_EACH must be a positive integer, got ${process.env.CORPUS_EACH}`)
}

const CORPUS = generateParityCorpus({ each: EACH })
const HOST_POLICY = (id) => id.startsWith("doc-") || id.startsWith("custom:")

test(`parity corpus covers four kinds and required edge shapes (${4 * EACH} documents)`, () => {
  assert.equal(CORPUS.length, 4 * EACH)
  const byKind = { valid: 0, invalid: 0, truncated: 0, random: 0 }
  let hasVT = false
  let hasFF = false
  let hasNEL = false
  let hasBOM = false
  let hasLoneCR = false
  let hasMarkAfterDelim = false
  let has17Digit = false
  let hasTrailingComma = false
  let hasDupKey = false
  let hasNestedFence = false

  for (const doc of CORPUS) {
    byKind[doc.kind]++
    const m = doc.markdown
    if (m.includes("\u000b")) hasVT = true
    if (m.includes("\u000c")) hasFF = true
    if (m.includes("\u0085")) hasNEL = true
    if (m.includes("\ufeff")) hasBOM = true
    if (/\r(?!\n)/.test(m)) hasLoneCR = true
    if (/[\n|`:][\u0301\u200d]/.test(m)) hasMarkAfterDelim = true
    if (m.includes("0.009363354416564107") || m.includes("123456789012345680000")) has17Digit = true
    if (m.includes(",]") || m.includes(",}")) hasTrailingComma = true
    if (m.includes('"title":"A","title":"B"') || m.includes('"value":"1","value":"2"')) hasDupKey = true
    if (m.includes("````") && m.includes("```")) hasNestedFence = true
  }

  assert.deepEqual(byKind, { valid: EACH, invalid: EACH, truncated: EACH, random: EACH })
  assert.ok(hasVT, "corpus must include VT (U+000B)")
  assert.ok(hasFF, "corpus must include FF (U+000C)")
  assert.ok(hasNEL, "corpus must include NEL (U+0085)")
  assert.ok(hasBOM, "corpus must include BOM (U+FEFF)")
  assert.ok(hasLoneCR, "corpus must include lone CR")
  assert.ok(hasMarkAfterDelim, "corpus must include combining marks after delimiters")
  assert.ok(has17Digit, "corpus must include 17-digit / large numbers")
  assert.ok(hasTrailingComma, "corpus must include trailing commas")
  assert.ok(hasDupKey, "corpus must include duplicate keys")
  assert.ok(hasNestedFence, "corpus must include nested 3-to-5-backtick fences")
})

function checkKind(kind, acceptReference) {
  const docs = CORPUS.filter((d) => d.kind === kind)
  const checkIntermediateLimit = Math.min(200, docs.length)
  for (let idx = 0; idx < docs.length; idx++) {
    const { name, markdown, streaming, chunkCuts } = docs[idx]
    const options = acceptReference ? { streaming, acceptReference } : { streaming }
    const full = parseAnswerMarkdown(markdown, options)
    const validation = validateAnswerBlocks(full)
    assert.equal(
      validation.valid,
      true,
      `${name}: invalid schema v1 (${JSON.stringify(validation.errors)})`,
    )

    const stream = createAnswerMarkdownStream(options)
    const points = Array.from(markdown)
    let prev = 0
    let update = null
    for (const cut of chunkCuts) {
      const delta = points.slice(prev, cut).join("")
      update = stream.append(delta)
      if (idx < checkIntermediateLimit && cut < points.length) {
        const prefix = points.slice(0, cut).join("")
        const expectedPrefix = parseAnswerMarkdown(prefix, options)
        assert.deepEqual(
          update.blocks,
          expectedPrefix,
          `${name}: intermediate mismatch at cut ${cut}/${points.length}`,
        )
      }
      prev = cut
    }
    const streamedBlocks = update ? update.blocks : stream.append("").blocks
    assert.deepEqual(streamedBlocks, full, `${name}: final stream mismatch`)
  }
}

for (const kind of ["valid", "invalid", "truncated", "random"]) {
  test(`parity corpus (${kind}, ${EACH} docs): default policy`, () => {
    checkKind(kind, undefined)
  })
  test(`parity corpus (${kind}, ${EACH} docs): custom acceptReference policy`, () => {
    checkKind(kind, HOST_POLICY)
  })
}
