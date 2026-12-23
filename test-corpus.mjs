import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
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

test("generate-corpus.mjs rejects invalid counts and honors --seed without --parity", () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "oam-corpus-cli-test-"))
  try {
    const badEach = spawnSync(
      process.execPath,
      ["scripts/generate-corpus.mjs", "--parity", "--each", "3OOO", "--out", join(dir, "bad.json")],
      { encoding: "utf8" },
    )
    assert.notEqual(badEach.status, 0, "non-numeric --each must fail")

    const zeroCount = spawnSync(
      process.execPath,
      ["scripts/generate-corpus.mjs", "--count", "0", "--out", join(dir, "zero.json")],
      { encoding: "utf8" },
    )
    assert.notEqual(zeroCount.status, 0, "zero --count must fail")

    const out1 = join(dir, "s1.json")
    const out2 = join(dir, "s2.json")
    const r1 = spawnSync(
      process.execPath,
      ["scripts/generate-corpus.mjs", "--count", "10", "--seed", "1", "--out", out1],
      { encoding: "utf8" },
    )
    const r2 = spawnSync(
      process.execPath,
      ["scripts/generate-corpus.mjs", "--count", "10", "--seed", "2", "--out", out2],
      { encoding: "utf8" },
    )
    assert.equal(r1.status, 0, r1.stderr)
    assert.equal(r2.status, 0, r2.stderr)
    assert.notEqual(readFileSync(out1, "utf8"), readFileSync(out2, "utf8"))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("run-suite.mjs compatibility fails on Swift compile/test errors and cleans temporary corpora", () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "oam-suite-compat-test-"))
  try {
    const runWithFakeSwift = (name, body) => {
      const bin = join(dir, name, "bin")
      const tmp = join(dir, name, "tmp")
      mkdirSync(bin, { recursive: true })
      mkdirSync(tmp)
      writeFileSync(
        join(bin, "swift"),
        `#!/bin/sh\n[ "$1" = --version ] && { echo "Swift version 6.4"; exit 0; }\n${body}\n`,
      )
      chmodSync(join(bin, "swift"), 0o755)
      const res = spawnSync(process.execPath, ["scripts/run-suite.mjs", "compatibility"], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: tmp, CORPUS_EACH: "10" },
      })
      const leftover = readdirSync(tmp).filter((f) => f.startsWith("oam-compat-") || f.startsWith("oam-swift-probe-"))
      return { res, leftover }
    }

    const compileErr = runWithFakeSwift(
      "compile",
      'echo "/pkg/Sources/AnswerMarkdown/AnswerContent.swift:12:3: error: cannot find \'x\' in scope" >&2; exit 1',
    )
    assert.notEqual(compileErr.res.status, 0, "Swift compile error must fail compatibility suite")
    assert.equal(compileErr.leftover.length, 0, `leaked temp dirs: ${compileErr.leftover.join(", ")}`)

    const testFail = runWithFakeSwift("testfail", '[ "$1" = package ] && { echo "{}"; exit 0; }; exit 1')
    assert.notEqual(testFail.res.status, 0, "Swift test failure must fail compatibility suite")
    assert.equal(testFail.leftover.length, 0, `leaked temp dirs: ${testFail.leftover.join(", ")}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
