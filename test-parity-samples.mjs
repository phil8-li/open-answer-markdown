// Permanent cross-language parity regression samples and fuzzer invariants.
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  canonicalSampleKey,
  evaluateAnswerTS,
  exactEqual,
  generateParityAnswers,
  makeCutPlans,
  parseArgs,
  slicePieces,
  stripSnapshot,
  upsertParitySamples,
  utcDateSeed,
} from "./scripts/parity-fuzz.mjs"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_SAMPLES_PATH = path.join(HERE, "Tests", "AnswerMarkdownTests", "parity-samples.json")
const api = await import(pathToFileURL(path.join(HERE, "dist", "index.js")).href)

const {
  answerSnapshotBlocks,
  applyAnswerChange,
  createAnswerDocument,
  emptyAnswerSnapshot,
  parseAnswerDocument,
  parseAnswerMarkdown,
  reuseAnswerBlocks,
  writeAnswerMarkdown,
} = api

const plain = (value) => JSON.parse(JSON.stringify(value))

function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i++
      else return true
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

const VALID_MODES = new Set([
  "whole-document",
  "whole-markdown",
  "write-markdown",
  "reuse-blocks",
  "stream-cuts",
])

function baseStepName(step) {
  const raw = typeof step === "string" && step.length > 0 ? step : "finish"
  const colon = raw.indexOf(":")
  return colon === -1 ? raw : raw.slice(0, colon)
}

function verifyParitySample(sample, idx) {
  const name = sample.name ?? `sample-${idx}`
  assert.equal(typeof sample.name, "string", `${name}: name must be a string`)
  assert.equal(typeof sample.seed, "number", `${name}: seed must be a number`)
  assert.ok(VALID_MODES.has(sample.mode), `${name}: unknown mode ${sample.mode}`)
  assert.equal(typeof sample.markdown, "string", `${name}: markdown must be a string`)
  assert.ok(Array.isArray(sample.cuts), `${name}: cuts must be an array`)
  assert.ok(Array.isArray(sample.pieces), `${name}: pieces must be an array`)
  assert.equal(typeof sample.step, "string", `${name}: step must be a string`)
  assert.ok("tsOutput" in sample, `${name}: missing tsOutput`)
  assert.ok("swiftOutput" in sample, `${name}: missing swiftOutput`)

  if (sample.needsHumanReview || sample.expected === null || sample.expected === undefined) {
    // Execute once so parser crashes surface, then fail on the unresolved cross-language divergence.
    parseAnswerDocument(sample.markdown)
    assert.fail(
      `Unresolved TS/Swift parity divergence '${name}' (${sample.mode} @ ${sample.step}): fix engine and set 'expected' to lock regression.`,
    )
  }

  const expected = sample.expected
  const opts = sample.options ?? {}

  if (sample.mode === "whole-document") {
    const actual = stripSnapshot(parseAnswerDocument(sample.markdown))
    assert.ok(exactEqual(actual, expected), `${name}: whole-document mismatch`)
  } else if (sample.mode === "whole-markdown") {
    const actual = plain(
      parseAnswerMarkdown(sample.markdown, {
        streaming: Boolean(opts.streaming),
        extendedMarkdown: Boolean(opts.extendedMarkdown),
        legacyFences: Boolean(opts.legacyFences),
      }),
    )
    assert.ok(exactEqual(actual, expected), `${name}: whole-markdown mismatch`)
  } else if (sample.mode === "write-markdown") {
    const doc = parseAnswerDocument(sample.markdown)
    const actual = {
      nodes: writeAnswerMarkdown(doc.nodes),
      blocks: writeAnswerMarkdown(answerSnapshotBlocks(doc)),
    }
    assert.ok(exactEqual(actual, expected), `${name}: write-markdown mismatch`)
  } else if (sample.mode === "reuse-blocks") {
    assert.equal(typeof sample.edit, "string", `${name}: reuse-blocks requires edit`)
    const before = parseAnswerDocument(sample.markdown)
    const after = parseAnswerDocument(sample.edit)
    const reusedSnap = reuseAnswerBlocks(before, after)
    const reusedBlocks = reuseAnswerBlocks(answerSnapshotBlocks(before), answerSnapshotBlocks(after))
    const actual = {
      snapshot: stripSnapshot(reusedSnap),
      blocks: plain(reusedBlocks),
    }
    assert.ok(exactEqual(actual, expected), `${name}: reuse-blocks mismatch`)
  } else if (sample.mode === "stream-cuts") {
    const pieces =
      sample.pieces.length > 0 ? sample.pieces : slicePieces(sample.markdown, sample.cuts)
    const rawStepTarget = sample.step || "finish"
    const stepTarget = baseStepName(rawStepTarget)

    const docV1 = createAnswerDocument({ changeVersion: 1 })
    const docV2 = createAnswerDocument({ changeVersion: 2 })
    let recvV1 = emptyAnswerSnapshot
    let recvV2 = emptyAnswerSnapshot
    let prefix = ""
    let captured = null

    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]
      prefix += piece
      const c1 = docV1.append(piece)
      const c2 = docV2.append(piece)
      recvV1 = applyAnswerChange(recvV1, JSON.parse(JSON.stringify(c1)))
      recvV2 = applyAnswerChange(recvV2, JSON.parse(JSON.stringify(c2)))
      const s1 = stripSnapshot(docV1.snapshot())
      const s2 = stripSnapshot(docV2.snapshot())
      const whole = createAnswerDocument()
      whole.append(prefix)
      const w = stripSnapshot(whole.snapshot())
      assert.ok(exactEqual(s1, s2), `${name}: v1 != v2 at append[${i}]`)
      assert.ok(exactEqual(stripSnapshot(recvV1), s1), `${name}: recvV1 != docV1 at append[${i}]`)
      assert.ok(exactEqual(stripSnapshot(recvV2), s2), `${name}: recvV2 != docV2 at append[${i}]`)
      assert.ok(exactEqual(s1, w), `${name}: incremental != whole at append[${i}]`)
      if (stepTarget === `append[${i}]`) captured = s1
    }

    if (sample.edit !== null && sample.edit !== undefined) {
      const c1 = docV1.sync(sample.edit)
      const c2 = docV2.sync(sample.edit)
      recvV1 = applyAnswerChange(recvV1, JSON.parse(JSON.stringify(c1)))
      recvV2 = applyAnswerChange(recvV2, JSON.parse(JSON.stringify(c2)))
      const s1 = stripSnapshot(docV1.snapshot())
      assert.ok(exactEqual(s1, stripSnapshot(docV2.snapshot())), `${name}: v1 != v2 at sync`)
      assert.ok(exactEqual(stripSnapshot(recvV1), s1), `${name}: recvV1 != docV1 at sync`)
      assert.ok(exactEqual(stripSnapshot(recvV2), s1), `${name}: recvV2 != docV2 at sync`)
      if (stepTarget === "sync") captured = s1
    }

    {
      const c1 = docV1.finish()
      const c2 = docV2.finish()
      recvV1 = applyAnswerChange(recvV1, JSON.parse(JSON.stringify(c1)))
      recvV2 = applyAnswerChange(recvV2, JSON.parse(JSON.stringify(c2)))
      const s1 = stripSnapshot(docV1.snapshot())
      assert.ok(exactEqual(s1, stripSnapshot(docV2.snapshot())), `${name}: v1 != v2 at finish`)
      assert.ok(exactEqual(stripSnapshot(recvV1), s1), `${name}: recvV1 != docV1 at finish`)
      assert.ok(exactEqual(stripSnapshot(recvV2), s1), `${name}: recvV2 != docV2 at finish`)
      if (stepTarget === "finish") captured = s1
    }

    if (sample.reopenEdit !== null && sample.reopenEdit !== undefined) {
      const sc1 = docV1.sync(sample.reopenEdit)
      const sc2 = docV2.sync(sample.reopenEdit)
      recvV1 = applyAnswerChange(recvV1, JSON.parse(JSON.stringify(sc1)))
      recvV2 = applyAnswerChange(recvV2, JSON.parse(JSON.stringify(sc2)))
      const s1 = stripSnapshot(docV1.snapshot())
      assert.ok(exactEqual(s1, stripSnapshot(docV2.snapshot())), `${name}: v1 != v2 at reopen`)
      assert.ok(exactEqual(stripSnapshot(recvV1), s1), `${name}: recvV1 != docV1 at reopen`)
      assert.ok(exactEqual(stripSnapshot(recvV2), s1), `${name}: recvV2 != docV2 at reopen`)
      if (stepTarget === "reopen") captured = s1

      const fc1 = docV1.finish()
      const fc2 = docV2.finish()
      recvV1 = applyAnswerChange(recvV1, JSON.parse(JSON.stringify(fc1)))
      recvV2 = applyAnswerChange(recvV2, JSON.parse(JSON.stringify(fc2)))
      const fs1 = stripSnapshot(docV1.snapshot())
      assert.ok(exactEqual(fs1, stripSnapshot(docV2.snapshot())), `${name}: v1 != v2 at reopenFinish`)
      assert.ok(exactEqual(stripSnapshot(recvV1), fs1), `${name}: recvV1 != docV1 at reopenFinish`)
      assert.ok(exactEqual(stripSnapshot(recvV2), fs1), `${name}: recvV2 != docV2 at reopenFinish`)
      if (stepTarget === "reopenFinish") captured = fs1
    }

    const targetActual = captured ?? stripSnapshot(docV1.snapshot())
    assert.ok(exactEqual(targetActual, expected), `${name}: stream-cuts (${rawStepTarget}) mismatch`)
  }
}

test("parity-samples.json: every recorded cross-language sample passes in TypeScript", () => {
  const samplesPath = process.env.ANSWER_PARITY_SAMPLES || DEFAULT_SAMPLES_PATH
  const samples = JSON.parse(readFileSync(samplesPath, "utf8"))
  assert.ok(Array.isArray(samples), "parity-samples.json must be a JSON array")

  for (let idx = 0; idx < samples.length; idx++) {
    verifyParitySample(samples[idx], idx)
  }
})

test("parity-samples.json: suffixed append steps match their prefix snapshot", () => {
  const suffixedSample = {
    name: "parity-suffixed-append-step",
    seed: 32,
    mode: "stream-cuts",
    options: { changeVersion: 2 },
    markdown: "| a | b |\n| --- | --- |\n| word word word ",
    cuts: [1, 2, 3, 12, 18, 25, 26, 28, 41],
    pieces: ["|", " ", "a", " | b |\n| ", "--- | ", "--- |\n|", " ", "wo", "rd word word "],
    edit: null,
    reopenEdit: null,
    step: "append[7]:swift-v2-replay",
    tsOutput: {
      withheld: 0,
      finished: false,
      nodes: [
        {
          key: "0",
          settled: false,
          block: {
            type: "table",
            header: [[{ text: "a" }], [{ text: "b" }]],
            rows: [[[{ text: "wo" }]]],
          },
        },
      ],
    },
    swiftOutput: {
      withheld: 0,
      finished: false,
      nodes: [
        {
          key: "0",
          settled: false,
          block: {
            type: "table",
            header: [[{ text: "a" }], [{ text: "b" }]],
            rows: [[[{ text: "wo!" }]]],
          },
        },
      ],
    },
    expected: {
      withheld: 0,
      finished: false,
      nodes: [
        {
          key: "0",
          settled: false,
          block: {
            type: "table",
            header: [[{ text: "a" }], [{ text: "b" }]],
            rows: [[[{ text: "wo" }]]],
          },
        },
      ],
    },
    needsHumanReview: false,
  }
  verifyParitySample(suffixedSample, 0)

  // Negative control: wrong expected snapshot must still fail even with a suffixed step.
  assert.throws(
    () =>
      verifyParitySample(
        {
          ...suffixedSample,
          name: "parity-suffixed-append-step-bad",
          expected: { ...suffixedSample.expected, finished: true },
        },
        1,
      ),
    /stream-cuts \(append\[7\]:swift-v2-replay\) mismatch/,
  )
})

test("parity-fuzz generator: deterministic seeds, surrogate-safe cuts, CRLF & grapheme splits, and sample dedup", () => {
  // Default UTC YYYYMMDD seed format
  const todaySeed = utcDateSeed(new Date("2026-12-31T03:17:00Z"))
  assert.equal(todaySeed, 20261231)

  const parsed = parseArgs(["--seed", "20261231", "--count", "40", "--cuts", "4"])
  assert.equal(parsed.seed, 20261231)
  assert.equal(parsed.count, 40)
  assert.equal(parsed.cuts, 4)

  // Same seed produces byte-identical corpus; different seed produces different corpus
  const a1 = generateParityAnswers({ count: 30, seed: 20260701, cutsPerAnswer: 3 })
  const a2 = generateParityAnswers({ count: 30, seed: 20260701, cutsPerAnswer: 3 })
  const b1 = generateParityAnswers({ count: 30, seed: 20260702, cutsPerAnswer: 3 })
  assert.deepEqual(a1, a2)
  assert.notDeepEqual(
    a1.map((x) => x.markdown),
    b1.map((x) => x.markdown),
  )

  // Surrogate safety + deliberate CRLF and grapheme-cluster splits
  const tricky = "cafe\u0301\r\n👨‍👩‍👧‍👦 🇫🇷 🚀\r\nend"
  const plans = makeCutPlans(tricky, 3)
  let sawCrlfSplit = false
  let sawGraphemeSplit = false
  for (const plan of plans) {
    const pieces = slicePieces(tricky, plan.cuts)
    assert.equal(pieces.join(""), tricky, "pieces must reassemble exact markdown")
    for (const p of pieces) {
      assert.equal(hasLoneSurrogate(p), false, "piece must never split a UTF-16 surrogate pair")
    }
    for (let i = 0; i < pieces.length - 1; i++) {
      if (pieces[i].endsWith("\r") && pieces[i + 1].startsWith("\n")) sawCrlfSplit = true
      if (
        (pieces[i].endsWith("e") && pieces[i + 1].startsWith("\u0301")) ||
        pieces[i + 1].startsWith("\u200d")
      ) {
        sawGraphemeSplit = true
      }
    }
  }
  assert.equal(sawCrlfSplit, true, "cut plans must split between CR and LF")
  assert.equal(sawGraphemeSplit, true, "cut plans must split inside grapheme clusters")

  // Sample upsert deduplication
  const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "oam-parity-test-"))
  try {
    const file = path.join(dir, "samples.json")
    const s1 = {
      name: "parity-1-whole-document-aaaa1111",
      seed: 1,
      mode: "whole-document",
      options: {},
      markdown: "# A",
      cuts: [],
      pieces: [],
      edit: null,
      reopenEdit: null,
      step: "parseAnswerDocument",
      tsOutput: { withheld: 0, finished: true, nodes: [] },
      swiftOutput: { withheld: 0, finished: true, nodes: [{ key: "0" }] },
      expected: null,
      needsHumanReview: true,
    }
    const r1 = upsertParitySamples(file, [s1, { ...s1, name: "parity-2-dup" }])
    assert.equal(r1.added, 1)
    assert.equal(r1.total, 1)
    assert.equal(canonicalSampleKey(s1), canonicalSampleKey({ ...s1, name: "parity-2-dup" }))
    const r2 = upsertParitySamples(file, [s1])
    assert.equal(r2.added, 0)
    assert.equal(r2.total, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // Planted TS throws are captured as selfDiffs instead of aborting the run
  const throwingApi = {
    ...api,
    parseAnswerDocument: () => {
      throw new Error("planted doc throw")
    },
  }
  const throwEval = evaluateAnswerTS(
    throwingApi,
    { id: 7, markdown: "# boom", edit: null, reopenEdit: null, plans: [{ name: "one", cuts: [6] }] },
    { modeFilter: "whole-document", selfCheck: true },
  )
  assert.equal(throwEval.selfDiffs.length, 1)
  assert.equal(throwEval.selfDiffs[0].id, 7)
  assert.equal(throwEval.selfDiffs[0].step, "parseAnswerDocument:ts-throw")
  assert.equal(throwEval.selfDiffs[0].tsOutput.error, "planted doc throw")
})
