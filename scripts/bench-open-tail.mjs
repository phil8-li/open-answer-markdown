// Offline benchmark for open-tail incremental parsing.
// Usage:
//   node --expose-gc scripts/bench-open-tail.mjs [baselineDistIndexJs] [--rounds 5] [--warmups 2] [--out report.json] [--quick]
//
// Compares baseline vs current builds with interleaved AB/BA round ordering when a baseline is passed.
// All AST equality checks, JSON wire-byte measurements, and per-step rewind diagnostics run outside timers.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { basename, dirname, resolve } from "node:path"
import { performance } from "node:perf_hooks"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import * as current from "../dist/index.js"

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    rounds: { type: "string", default: "5" },
    warmups: { type: "string", default: "2" },
    out: { type: "string" },
    quick: { type: "boolean", default: false },
    "no-extra": { type: "boolean", default: false },
    "mem-length": { type: "string", default: "8192" },
  },
})

const baselineArg = positionals[0]
const baseline = baselineArg ? await import(pathToFileURL(resolve(baselineArg))) : null
const rounds = Number(values.rounds)
const warmups = Number(values.warmups)
const memLength = Number(values["mem-length"])
if (!Number.isInteger(rounds) || rounds < 1) throw new RangeError(`--rounds must be a positive integer (got ${values.rounds})`)
if (!Number.isInteger(warmups) || warmups < 0) throw new RangeError(`--warmups must be a non-negative integer (got ${values.warmups})`)

const SMALL = 512
const CORE_SHAPES = ["table", "marker", "list", "link", "plain", "boldLabelLines"]
const EXTRA_SHAPES = ["contBold", "listOl", "tickStars", "starCodeSpans", "headingH1"]
const PROBE_LENGTHS = [2048, 4096, 8192]
const PROBE_STEPS = [1, 64]
const SCALE_LENGTHS = values.quick ? [2048, 4096] : [4096, 8192, 16384]

function makeSource(shape, n) {
  switch (shape) {
    case "table": return `| a | b |\n| --- | --- |\n| 1 | ${"文".repeat(n)} |`
    case "marker": return `**${"文".repeat(n)}`
    case "list": return `- ${"文".repeat(n)}`
    case "listOl": return `1. ${"文".repeat(n)}`
    case "link": return `[a](https://${"a".repeat(n)}`
    case "plain": return "文".repeat(n)
    case "contBold": return `a\n**${"文".repeat(n)}`
    case "tickStars": return `\`${"a*".repeat(Math.ceil(n / 2)).slice(0, n)}`
    case "starCodeSpans": return `x *${"`a` ".repeat(Math.ceil(n / 4)).slice(0, n)}`
    case "boldLabelLines": return `Intro\n${"**Label:** some words that follow\n".repeat(Math.ceil(Math.max(1, n - 6) / 34))}`
    case "headingH1": return `# ${"文".repeat(n)}`
    default: throw new Error(`Unknown shape: ${shape}`)
  }
}

function makeChunks(text, step) {
  const chunks = []
  for (let i = 0; i < text.length; i += step) chunks.push(text.slice(i, i + step))
  return chunks
}

function quantile(list, p) {
  const sorted = list.toSorted((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]
}

const roundNum = (value, digits = 3) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null)
const pctReduction = (before, after) => (before > 0 ? roundNum(((before - after) / before) * 100, 2) : null)

function optionsOf(withAcceptRef) {
  return withAcceptRef ? { acceptReference: () => false } : {}
}

/** Deterministic work, wire-bytes, invalidation, and per-step rewind scan (runs outside timing). */
function inspectRun(api, kind, text, chunks, step, withAcceptRef, expected, { measureWire = false, traceRewinds = false } = {}) {
  const opts = optionsOf(withAcceptRef)
  let wireBytes = 0
  let maxStepWorkAfterSmall = 0
  let rewindStepsAfterSmall = 0
  let rewindWorkAfterSmall = 0
  let prevWork = 0
  let pos = 0

  if (kind === "document") {
    const doc = api.createAnswerDocument(opts)
    for (let i = 0; i < chunks.length; i++) {
      const ch = chunks[i]
      const change = doc.append(ch)
      pos += ch.length
      if (measureWire) wireBytes += Buffer.byteLength(JSON.stringify(change), "utf8")
      if (traceRewinds) {
        const cur = doc.stats().parsed
        const delta = cur - prevWork
        prevWork = cur
        if (pos > SMALL + 64) {
          if (delta > maxStepWorkAfterSmall) maxStepWorkAfterSmall = delta
          if (delta > Math.max(64, step * 16)) {
            rewindStepsAfterSmall++
            rewindWorkAfterSmall += delta
          }
        }
      }
    }
    const endChange = doc.finish()
    if (measureWire) wireBytes += Buffer.byteLength(JSON.stringify(endChange), "utf8")
    const stats = doc.stats()
    const blocks = api.answerSnapshotBlocks(doc.snapshot())
    assert.deepEqual(JSON.parse(JSON.stringify(blocks)), expected, `AST mismatch (${kind})`)
    return {
      parsed: stats.parsed,
      reparsedChars: null,
      work: stats.parsed,
      charsPerSource: roundNum(stats.parsed / text.length, 3),
      statsInvalidations: stats.rewrites,
      invalidationMetric: "stats.rewrites",
      wireBytes: measureWire ? wireBytes : null,
      wireBytesPerSource: measureWire ? roundNum(wireBytes / text.length, 2) : null,
      ...(traceRewinds ? { maxStepWorkAfterSmall, rewindStepsAfterSmall, rewindWorkAfterSmall } : {}),
    }
  }

  const stream = api.createAnswerMarkdownStream({ streaming: true, ...opts })
  let last = { blocks: [] }
  for (let i = 0; i < chunks.length; i++) {
    const ch = chunks[i]
    last = stream.append(ch)
    pos += ch.length
    if (measureWire) wireBytes += Buffer.byteLength(JSON.stringify(last.patches), "utf8")
    if (traceRewinds) {
      const cur = stream.stats().reparsedChars
      const delta = cur - prevWork
      prevWork = cur
      if (pos > SMALL + 64) {
        if (delta > maxStepWorkAfterSmall) maxStepWorkAfterSmall = delta
        if (delta > Math.max(64, step * 16)) {
          rewindStepsAfterSmall++
          rewindWorkAfterSmall += delta
        }
      }
    }
  }
  const stats = stream.stats()
  assert.deepEqual(JSON.parse(JSON.stringify(last.blocks)), expected, `AST mismatch (${kind})`)
  return {
    parsed: null,
    reparsedChars: stats.reparsedChars,
    work: stats.reparsedChars,
    charsPerSource: roundNum(stats.reparsedChars / text.length, 3),
    statsInvalidations: stats.invalidations,
    invalidationMetric: "stats.invalidations",
    wireBytes: measureWire ? wireBytes : null,
    wireBytesPerSource: measureWire ? roundNum(wireBytes / text.length, 2) : null,
    ...(traceRewinds ? { maxStepWorkAfterSmall, rewindStepsAfterSmall, rewindWorkAfterSmall } : {}),
  }
}

function timeOnce(api, kind, chunks, withAcceptRef) {
  const opts = optionsOf(withAcceptRef)
  if (kind === "document") {
    const doc = api.createAnswerDocument(opts)
    const t0 = performance.now()
    for (let i = 0; i < chunks.length; i++) doc.append(chunks[i])
    doc.finish()
    const elapsed = performance.now() - t0
    return { elapsed, doc }
  }
  const stream = api.createAnswerMarkdownStream({ streaming: true, ...opts })
  let last
  const t0 = performance.now()
  for (let i = 0; i < chunks.length; i++) last = stream.append(chunks[i])
  const elapsed = performance.now() - t0
  return { elapsed, stream, last }
}

function summarizeTimes(times) {
  return {
    n: times.length,
    p50Ms: roundNum(quantile(times, 0.5), 3),
    p95Ms: roundNum(quantile(times, 0.95), 3),
    minMs: roundNum(Math.min(...times), 3),
    maxMs: roundNum(Math.max(...times), 3),
  }
}

function measureRetained(api, kind, text, step = 1) {
  if (!globalThis.gc) return null
  const chunks = makeChunks(text, step)
  globalThis.gc()
  globalThis.gc()
  const before = process.memoryUsage()
  let holder
  if (kind === "document") {
    const doc = api.createAnswerDocument()
    for (let i = 0; i < chunks.length; i++) doc.append(chunks[i])
    holder = doc
  } else {
    const stream = api.createAnswerMarkdownStream({ streaming: true })
    for (let i = 0; i < chunks.length; i++) stream.append(chunks[i])
    holder = stream
  }
  globalThis.gc()
  globalThis.gc()
  const after = process.memoryUsage()
  // Touch holder after GC so it cannot be collected early.
  const keepChars = kind === "document" ? holder.stats().chars : holder.stats().totalChars
  assert.equal(keepChars, text.length)
  return {
    length: text.length,
    step,
    rssBytes: after.rss,
    rssDeltaBytes: after.rss - before.rss,
    heapUsedBeforeBytes: before.heapUsed,
    heapUsedAfterBytes: after.heapUsed,
    retainedHeapBytes: after.heapUsed - before.heapUsed,
  }
}

const baselineLabel = baselineArg ? `${basename(dirname(resolve(baselineArg)))}/${basename(baselineArg)}` : null
const meta = {
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  gcExposed: typeof globalThis.gc === "function",
  baseline: baselineLabel,
  interleavedOrder: baseline ? "AB/BA alternating across rounds" : "single",
  warmups,
  rounds,
  scaleLengths: SCALE_LENGTHS,
  probeLengths: PROBE_LENGTHS,
  probeSteps: PROBE_STEPS,
  memoryLength: memLength,
  timestamp: new Date().toISOString(),
}

// 1. Scaling & interleaved timing matrix (step=1, 4096 -> 8192 -> 16384).
const scaling = []
for (const shape of CORE_SHAPES) {
  for (const kind of ["document", "stream"]) {
    for (const acceptReference of [false, true]) {
      const entries = {}
      for (const n of SCALE_LENGTHS) {
        const text = makeSource(shape, n)
        const chunks = makeChunks(text, 1)
        const opts = optionsOf(acceptReference)
        const expected = JSON.parse(JSON.stringify(
          kind === "document"
            ? current.parseAnswerMarkdown(text, opts)
            : current.parseAnswerMarkdown(text, { streaming: true, ...opts }),
        ))
        // Deterministic work + AST check + wire bytes + rewind diagnostic outside timing loops.
        const curInspect = inspectRun(current, kind, text, chunks, 1, acceptReference, expected, {
          measureWire: !acceptReference,
          traceRewinds: !acceptReference && n === Math.min(8192, SCALE_LENGTHS[SCALE_LENGTHS.length - 1]),
        })
        const baseInspect = baseline
          ? inspectRun(baseline, kind, text, chunks, 1, acceptReference, expected, {
              measureWire: !acceptReference,
              traceRewinds: !acceptReference && n === Math.min(8192, SCALE_LENGTHS[SCALE_LENGTHS.length - 1]),
            })
          : null

        const curTimes = []
        const baseTimes = []
        for (let r = -warmups; r < rounds; r++) {
          const order = baseline ? ((r & 1) === 0 ? ["baseline", "current"] : ["current", "baseline"]) : ["current"]
          for (const slot of order) {
            const api = slot === "baseline" ? baseline : current
            const { elapsed } = timeOnce(api, kind, chunks, acceptReference)
            if (r >= 0) (slot === "baseline" ? baseTimes : curTimes).push(elapsed)
          }
        }
        const curTiming = summarizeTimes(curTimes)
        const baseTiming = baseline ? summarizeTimes(baseTimes) : null
        entries[n] = {
          len: text.length,
          current: { ...curInspect, ...curTiming },
          baseline: baseInspect ? { ...baseInspect, ...baseTiming } : null,
          delta: baseInspect
            ? {
                workReductionPct: pctReduction(baseInspect.work, curInspect.work),
                p50Speedup: baseTiming.p50Ms > 0 ? roundNum(baseTiming.p50Ms / curTiming.p50Ms, 2) : null,
                p95Speedup: baseTiming.p95Ms > 0 ? roundNum(baseTiming.p95Ms / curTiming.p95Ms, 2) : null,
                wireReductionPct: curInspect.wireBytes !== null ? pctReduction(baseInspect.wireBytes, curInspect.wireBytes) : null,
              }
            : null,
        }
      }
      const ratio = (side, a, b) => (entries[a]?.[side] && entries[b]?.[side] ? roundNum(entries[b][side].work / entries[a][side].work, 3) : null)
      const growth = {
        current: {
          "8K/4K": ratio("current", 4096, 8192),
          "16K/8K": ratio("current", 8192, 16384),
          ...(values.quick ? { "4K/2K": ratio("current", 2048, 4096) } : {}),
        },
        baseline: baseline
          ? {
              "8K/4K": ratio("baseline", 4096, 8192),
              "16K/8K": ratio("baseline", 8192, 16384),
              ...(values.quick ? { "4K/2K": ratio("baseline", 2048, 4096) } : {}),
            }
          : null,
      }
      const row = { shape, kind, acceptReference, step: 1, growth, lengths: entries }
      scaling.push(row)
      const topN = SCALE_LENGTHS[SCALE_LENGTHS.length - 1]
      const top = entries[topN]
      console.log(JSON.stringify({
        section: "scaling",
        shape,
        kind,
        acceptReference,
        n: topN,
        work: top.current.work,
        baseWork: top.baseline?.work ?? null,
        workReductionPct: top.delta?.workReductionPct ?? null,
        growth: growth.current,
        p50Ms: top.current.p50Ms,
        p95Ms: top.current.p95Ms,
        samples: top.current.n,
        baseP50Ms: top.baseline?.p50Ms ?? null,
        p50Speedup: top.delta?.p50Speedup ?? null,
        wireBytes: top.current.wireBytes,
        statsInvalidations: top.current.statsInvalidations,
      }))
    }
  }
}

// 2. Deterministic probe matrix (2048, 4096, 8192 x step 1, 64).
const probe = []
const probeShapes = values["no-extra"] ? CORE_SHAPES : [...CORE_SHAPES, ...EXTRA_SHAPES]
for (const shape of probeShapes) {
  for (const n of PROBE_LENGTHS) {
    const text = makeSource(shape, n)
    for (const step of PROBE_STEPS) {
      const chunks = makeChunks(text, step)
      const refVariants = CORE_SHAPES.includes(shape) ? [false, true] : [false]
      for (const acceptReference of refVariants) {
        const opts = optionsOf(acceptReference)
        const expDoc = JSON.parse(JSON.stringify(current.parseAnswerMarkdown(text, opts)))
        const expStream = JSON.parse(JSON.stringify(current.parseAnswerMarkdown(text, { streaming: true, ...opts })))
        const curDoc = inspectRun(current, "document", text, chunks, step, acceptReference, expDoc)
        const curStream = inspectRun(current, "stream", text, chunks, step, acceptReference, expStream)
        const baseDoc = baseline ? inspectRun(baseline, "document", text, chunks, step, acceptReference, expDoc) : null
        const baseStream = baseline ? inspectRun(baseline, "stream", text, chunks, step, acceptReference, expStream) : null
        probe.push({
          shape, n, len: text.length, step, acceptReference,
          current: { parsed: curDoc.parsed, reparsedChars: curStream.reparsedChars, rewrites: curDoc.statsInvalidations, invalidations: curStream.statsInvalidations },
          baseline: baseline ? { parsed: baseDoc.parsed, reparsedChars: baseStream.reparsedChars } : null,
          delta: baseline
            ? {
                docReductionPct: pctReduction(baseDoc.parsed, curDoc.parsed),
                streamReductionPct: pctReduction(baseStream.reparsedChars, curStream.reparsedChars),
              }
            : null,
        })
      }
    }
  }
}

// 3. Retained memory snapshot (requires --expose-gc).
const memory = []
if (globalThis.gc) {
  for (const kind of ["document", "stream"]) {
    const curPlain = measureRetained(current, kind, makeSource("plain", memLength), 1)
    const basePlain = baseline ? measureRetained(baseline, kind, makeSource("plain", memLength), 1) : null
    for (const shape of CORE_SHAPES) {
      const text = makeSource(shape, memLength)
      const curMem = shape === "plain" ? curPlain : measureRetained(current, kind, text, 1)
      const baseMem = baseline ? (shape === "plain" ? basePlain : measureRetained(baseline, kind, text, 1)) : null
      const entry = {
        shape,
        kind,
        current: { ...curMem, extraRetainedVsPlainBytes: curMem.retainedHeapBytes - curPlain.retainedHeapBytes },
        baseline: baseMem ? { ...baseMem, extraRetainedVsPlainBytes: baseMem.retainedHeapBytes - basePlain.retainedHeapBytes } : null,
      }
      memory.push(entry)
      console.log(JSON.stringify({
        section: "memory",
        shape,
        kind,
        n: memLength,
        retainedHeapBytes: entry.current.retainedHeapBytes,
        extraVsPlainBytes: entry.current.extraRetainedVsPlainBytes,
        rssBytes: entry.current.rssBytes,
        baseRetainedHeapBytes: entry.baseline?.retainedHeapBytes ?? null,
      }))
    }
  }
}

const report = { meta, scaling, probe, memory }
if (values.out) {
  writeFileSync(values.out, JSON.stringify(report, null, 2))
  console.error(`Wrote report to ${values.out}`)
}
