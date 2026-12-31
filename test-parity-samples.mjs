// Permanent cross-language parity regression samples and fuzzer invariants.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { test } from "node:test"
import assert from "node:assert/strict"
import {
  canonicalSampleKey,
  classifyDiff,
  evaluateAnswerTS,
  exactEqual,
  generateParityAnswers,
  makeCutPlans,
  parseArgs,
  runParityFuzz,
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

  // CLI defaults: shrinking is bounded (25), stored samples are unlimited (null)
  const defaultArgs = parseArgs([])
  assert.equal(defaultArgs.maxShrink, 25)
  assert.equal(defaultArgs.maxSamples, null)
  const customArgs = parseArgs(["--max-shrink", "8", "--max-samples", "40"])
  assert.equal(customArgs.maxShrink, 8)
  assert.equal(customArgs.maxSamples, 40)
})

function makeCleanOracleSwiftRunner() {
  const mdVariants = [
    ["mdDefault", { streaming: false, extendedMarkdown: false, legacyFences: false }],
    ["mdStream", { streaming: true, extendedMarkdown: false, legacyFences: false }],
    ["mdExt", { streaming: false, extendedMarkdown: true, legacyFences: false }],
    ["mdExtStream", { streaming: true, extendedMarkdown: true, legacyFences: false }],
    ["mdLegacy", { streaming: false, extendedMarkdown: false, legacyFences: true }],
  ]
  return {
    lastTotalDiffs: 0,
    runCorpus({ corpus, swiftChangesPath = null }) {
      const diffs = []
      const changeLines = []
      for (const row of corpus) {
        const id = row.id
        const md = row.markdown
        if (row.whole) {
          let parsedDoc = null
          if (row.whole.doc) {
            parsedDoc = parseAnswerDocument(md)
            const actual = stripSnapshot(parsedDoc)
            if (!exactEqual(actual, row.whole.doc)) {
              diffs.push({
                id,
                mode: "whole-document",
                planIndex: null,
                options: {},
                step: "parseAnswerDocument",
                tsOutput: row.whole.doc,
                swiftOutput: actual,
              })
            }
          }
          for (const [key, opts] of mdVariants) {
            if (!row.whole[key]) continue
            const actual = plain(parseAnswerMarkdown(md, opts))
            if (!exactEqual(actual, row.whole[key])) {
              diffs.push({
                id,
                mode: "whole-markdown",
                planIndex: null,
                options: opts,
                step: key,
                tsOutput: row.whole[key],
                swiftOutput: actual,
              })
            }
          }
          if (row.whole.writtenNodes !== undefined && row.whole.writtenBlocks !== undefined) {
            const doc = parsedDoc ?? parseAnswerDocument(md)
            parsedDoc = doc
            const actualNodes = writeAnswerMarkdown(doc.nodes)
            const actualBlocks = writeAnswerMarkdown(answerSnapshotBlocks(doc))
            if (!exactEqual(actualNodes, row.whole.writtenNodes) || !exactEqual(actualBlocks, row.whole.writtenBlocks)) {
              diffs.push({
                id,
                mode: "write-markdown",
                planIndex: null,
                options: {},
                step: !exactEqual(actualNodes, row.whole.writtenNodes) ? "write-nodes" : "write-blocks",
                tsOutput: { nodes: row.whole.writtenNodes, blocks: row.whole.writtenBlocks },
                swiftOutput: { nodes: actualNodes, blocks: actualBlocks },
              })
            }
          }
          if (row.whole.reuse && row.edit !== null) {
            const doc = parsedDoc ?? parseAnswerDocument(md)
            const after = parseAnswerDocument(row.edit)
            const actualReuse = {
              snapshot: stripSnapshot(reuseAnswerBlocks(doc, after)),
              blocks: plain(reuseAnswerBlocks(answerSnapshotBlocks(doc), answerSnapshotBlocks(after))),
            }
            if (!exactEqual(actualReuse, row.whole.reuse)) {
              diffs.push({
                id,
                mode: "reuse-blocks",
                planIndex: null,
                options: {},
                step: "reuseAnswerBlocks",
                tsOutput: row.whole.reuse,
                swiftOutput: actualReuse,
              })
            }
          }
        }
        if (Array.isArray(row.streams)) {
          for (let planIndex = 0; planIndex < row.streams.length; planIndex++) {
            const plan = row.streams[planIndex]
            const pieces = slicePieces(md, plan.cuts)
            const doc = createAnswerDocument({ changeVersion: 1 })
            let failed = false
            for (let i = 0; i < pieces.length; i++) {
              doc.append(pieces[i])
              const actual = stripSnapshot(doc.snapshot())
              if (i < plan.snapshots.length && !exactEqual(actual, plan.snapshots[i])) {
                failed = true
                diffs.push({
                  id,
                  mode: "stream-cuts",
                  planIndex,
                  options: { changeVersion: 1 },
                  step: `append[${i}]`,
                  tsOutput: plan.snapshots[i],
                  swiftOutput: actual,
                })
                break
              }
            }
            if (!failed && plan.finished) {
              doc.finish()
              const actual = stripSnapshot(doc.snapshot())
              if (!exactEqual(actual, plan.finished)) {
                diffs.push({
                  id,
                  mode: "stream-cuts",
                  planIndex,
                  options: { changeVersion: 1 },
                  step: "finish",
                  tsOutput: plan.finished,
                  swiftOutput: actual,
                })
              }
            }
          }
        }
      }
      if (swiftChangesPath) {
        writeFileSync(swiftChangesPath, changeLines.join("\n"))
      }
      this.lastTotalDiffs = diffs.length
      return diffs
    },
  }
}

test("parity-fuzz: captures both a common italic fault and a rare writer fault with exact true divergence total", async () => {
  const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "oam-parity-two-faults-"))
  const phrase = "café Αλφα"
  try {
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ type: "module" }))
    const fakeDist = path.join(dir, "dist")
    cpSync(path.join(HERE, "dist"), fakeDist, { recursive: true })

    // Fault 1 (common): mutate every italic run text by appending "!"
    const enginePath = path.join(fakeDist, "answer-engine.js")
    const engineBefore = readFileSync(enginePath, "utf8")
    const engineAfter = engineBefore.replace("run.italic = true;", 'run.italic = true; run.text += "!";')
    assert.notEqual(engineAfter, engineBefore, "expected to plant italic fault in temp dist/answer-engine.js")
    writeFileSync(enginePath, engineAfter)

    // Fault 2 (rare): mutate writeAnswerMarkdown output for one rare two-word phrase (hits answer 63 of seed 7)
    const writerPath = path.join(fakeDist, "write-markdown.js")
    const writerBefore = readFileSync(writerPath, "utf8")
    const writerAfter = writerBefore.replace(
      '.join("\\n\\n");',
      `.join("\\n\\n").replaceAll(${JSON.stringify(phrase)}, ${JSON.stringify(phrase + "?")});`,
    )
    assert.notEqual(writerAfter, writerBefore, "expected to plant rare writer fault in temp dist/write-markdown.js")
    writeFileSync(writerPath, writerAfter)

    const outSamples = path.join(dir, "parity-samples.json")
    const oracleRunner = makeCleanOracleSwiftRunner()
    let capturedRawTotal = 0
    const countingRunner = {
      lastTotalDiffs: 0,
      runCorpus(args) {
        const res = oracleRunner.runCorpus(args)
        this.lastTotalDiffs = oracleRunner.lastTotalDiffs
        // Record the initial full-corpus run total (before shrinking calls with quiet: true).
        if (!args.quiet) capturedRawTotal = this.lastTotalDiffs
        return res
      },
    }

    const errors = []
    const origError = console.error
    const origLog = console.log
    console.error = (...args) => errors.push(args.join(" "))
    console.log = () => {}
    let result
    try {
      result = await runParityFuzz({
        seed: 7,
        count: 100,
        cuts: 2,
        outSamples,
        tsModule: path.join(fakeDist, "index.js"),
        maxShrink: 4,
        swiftRunner: countingRunner,
      })
    } finally {
      console.error = origError
      console.log = origLog
    }

    assert.equal(result.ok, false)
    assert.ok(capturedRawTotal > 100, `expected > 100 raw divergences to prove no 100-cap, got ${capturedRawTotal}`)
    assert.equal(result.divergences, capturedRawTotal, "reported divergences must match exact true divergence count")
    assert.equal(result.omitted, 0, "default run must omit zero distinct fault signatures")
    assert.equal(result.shrunk, 4, "shrinking must honor maxShrink budget")
    assert.ok(result.unshrunk > 0, "remaining distinct signatures beyond shrink budget must be preserved unshrunk")

    const failLine = errors.find((line) => line.startsWith("parity-fuzz FAIL:"))
    assert.ok(failLine, "expected parity-fuzz FAIL summary line on stderr")
    assert.match(
      failLine,
      new RegExp(`divergences=${capturedRawTotal}\\b.*shrunk=4\\b.*unshrunk=${result.unshrunk}\\b.*omitted=0\\b`),
    )

    const stored = JSON.parse(readFileSync(outSamples, "utf8"))
    assert.ok(stored.length >= 2, "expected multiple stored samples")
    const hasCommonItalic = stored.some(
      (s) => s.mode === "whole-document" && JSON.stringify(s.tsOutput).includes("!"),
    )
    const rareWriterSamples = stored.filter(
      (s) => s.mode === "write-markdown" && JSON.stringify(s.tsOutput).includes(`${phrase}?`),
    )
    assert.equal(hasCommonItalic, true, "common italic fault must be captured in output parity-samples.json")
    assert.ok(rareWriterSamples.length >= 1, "rare writer fault must NOT be hidden behind common italic fault")

    // Verify classifyDiff distinguishes the two faults cleanly so the shrinker cannot collapse them together.
    const commonSig = classifyDiff(stored.find((s) => s.mode === "write-markdown" && !JSON.stringify(s.tsOutput).includes(`${phrase}?`))).signature
    const rareSig = classifyDiff(rareWriterSamples[0]).signature
    assert.notEqual(commonSig, rareSig, "common and rare write-markdown faults must have distinct fault signatures")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
