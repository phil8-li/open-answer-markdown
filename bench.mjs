import { performance } from "node:perf_hooks"
import { createAnswerMarkdownStream, parseAnswerMarkdown } from "./dist/index.js"

function percentile(sorted, p) {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[idx]
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const sum = sorted.reduce((acc, v) => acc + v, 0)
  return {
    count: sorted.length,
    meanMs: sum / sorted.length,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted[sorted.length - 1] ?? 0,
  }
}

function buildMixed100KiB() {
  const parts = []
  let bytes = 0
  let i = 0
  while (bytes < 100 * 1024) {
    const section = [
      `# Section ${i}: Résumé Q3 🚀 — 季度报告`,
      "",
      `Revenue rose **14.${i % 10}%** in *東京* with \`metric_${i}\`, [details](https://example.com/r/${i}) and [ref](ref:doc-${i}).`,
      "",
      `- Verify **café** throughput`,
      `- Ship \`chart\` #${i} 📊`,
      "",
      `> Quoted summary for section ${i} with **bold** emphasis.`,
      "",
      "| Region | Q2 | Q3 |",
      "| --- | --- | --- |",
      `| France 🇫🇷 | ${40 + (i % 20)} | **${48 + (i % 20)}** |`,
      `| 東京 | ${30 + (i % 15)} | *${35 + (i % 15)}* |`,
      "",
      "---",
      "",
      "```ts",
      `export function score${i}(x: number) {`,
      `  return x * ${(i % 7) + 1}`,
      "}",
      "```",
      "",
      "```chart",
      JSON.stringify({
        title: `Series ${i}`,
        kind: i % 2 === 0 ? "bar" : "line",
        labels: ["Q1", "Q2", "Q3"],
        series: [{ label: "Rev", values: [10 + (i % 5), 20 + (i % 7), 30 + (i % 9)] }],
      }),
      "```",
      "",
      "```context",
      `doc-${i}`,
      "```",
      "",
    ].join("\n")
    parts.push(section)
    bytes += Buffer.byteLength(section, "utf8")
    i++
  }
  return parts.join("")
}

function buildClosedFences100KiB() {
  const parts = []
  let bytes = 0
  let i = 0
  const payload = "x".repeat(180)
  while (bytes < 100 * 1024) {
    const block = `\`\`\`ts\n// fence ${i}\nconst sample${i} = "${payload}"\nconst id${i} = ${i}\n\`\`\`\n`
    parts.push(block)
    bytes += Buffer.byteLength(block, "utf8")
    i++
  }
  return parts.join("")
}

function buildPrefixes(text, chunkTarget = 200) {
  const codePoints = Array.from(text)
  const step = Math.max(1, Math.ceil(codePoints.length / chunkTarget))
  const prefixes = []
  let acc = ""
  for (let i = 0; i < codePoints.length; i += step) {
    acc += codePoints.slice(i, i + step).join("")
    prefixes.push(acc)
  }
  if (prefixes[prefixes.length - 1] !== text) prefixes.push(text)
  return prefixes
}

function runIncrementalBench(text, { warmupRuns = 5, measuredRuns = 25, chunkTarget = 200 } = {}) {
  const prefixes = buildPrefixes(text, chunkTarget)

  for (let w = 0; w < warmupRuns; w++) {
    const stream = createAnswerMarkdownStream({ streaming: true })
    for (const prefix of prefixes) stream(prefix)
  }

  const runTotals = []
  const chunkLatencies = []
  let finalBlocks = 0
  for (let r = 0; r < measuredRuns; r++) {
    const stream = createAnswerMarkdownStream({ streaming: true })
    const runStart = performance.now()
    let blocks = []
    for (const prefix of prefixes) {
      const c0 = performance.now()
      blocks = stream(prefix)
      chunkLatencies.push(performance.now() - c0)
    }
    runTotals.push(performance.now() - runStart)
    finalBlocks = blocks.length
  }

  return {
    bytes: Buffer.byteLength(text, "utf8"),
    chunks: prefixes.length,
    blocks: finalBlocks,
    perChunk: summarize(chunkLatencies),
    fullStream: summarize(runTotals),
  }
}

function runNaiveFullReparseBench(text, { warmupRuns = 2, measuredRuns = 5, chunkTarget = 200 } = {}) {
  const prefixes = buildPrefixes(text, chunkTarget)

  for (let w = 0; w < warmupRuns; w++) {
    for (const prefix of prefixes) parseAnswerMarkdown(prefix, { streaming: true })
  }

  const runTotals = []
  const chunkLatencies = []
  for (let r = 0; r < measuredRuns; r++) {
    const runStart = performance.now()
    for (const prefix of prefixes) {
      const c0 = performance.now()
      parseAnswerMarkdown(prefix, { streaming: true })
      chunkLatencies.push(performance.now() - c0)
    }
    runTotals.push(performance.now() - runStart)
  }

  return {
    perChunk: summarize(chunkLatencies),
    fullStream: summarize(runTotals),
  }
}

function runSingleShotBench(text, { warmupRuns = 5, measuredRuns = 25 } = {}) {
  for (let w = 0; w < warmupRuns; w++) parseAnswerMarkdown(text)
  const samples = []
  for (let r = 0; r < measuredRuns; r++) {
    const t0 = performance.now()
    parseAnswerMarkdown(text)
    samples.push(performance.now() - t0)
  }
  return summarize(samples)
}

const mixedDoc = buildMixed100KiB()
const fencesDoc = buildClosedFences100KiB()

const results = {
  node: process.version,
  platform: `${process.platform} ${process.arch}`,
  mixed100KiB: {
    incremental: runIncrementalBench(mixedDoc),
    naiveFullReparse: runNaiveFullReparseBench(mixedDoc),
    singleShot: runSingleShotBench(mixedDoc),
  },
  closedFences100KiB: {
    incremental: runIncrementalBench(fencesDoc),
    naiveFullReparse: runNaiveFullReparseBench(fencesDoc),
  },
}

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(results, null, 2))
} else {
  const fmt = (n) => n.toFixed(3)
  const m = results.mixed100KiB
  const f = results.closedFences100KiB
  console.log(`open-answer-markdown 100 KiB benchmark (Node ${results.node}, ${results.platform})`)
  console.log("")
  console.log(
    `1. Mixed Unicode report (${(m.incremental.bytes / 1024).toFixed(1)} KiB, ${m.incremental.chunks} chunks, ${m.incremental.blocks} final blocks):`,
  )
  console.log(
    `   incremental stream per-chunk : p50=${fmt(m.incremental.perChunk.p50Ms)} ms, p95=${fmt(m.incremental.perChunk.p95Ms)} ms`,
  )
  console.log(
    `   incremental stream total     : p50=${fmt(m.incremental.fullStream.p50Ms)} ms, p95=${fmt(m.incremental.fullStream.p95Ms)} ms`,
  )
  console.log(
    `   naive full re-parse per-chunk: p50=${fmt(m.naiveFullReparse.perChunk.p50Ms)} ms, p95=${fmt(m.naiveFullReparse.perChunk.p95Ms)} ms`,
  )
  console.log(
    `   naive full re-parse total    : p50=${fmt(m.naiveFullReparse.fullStream.p50Ms)} ms, p95=${fmt(m.naiveFullReparse.fullStream.p95Ms)} ms`,
  )
  console.log(
    `   single-shot final parse      : p50=${fmt(m.singleShot.p50Ms)} ms, p95=${fmt(m.singleShot.p95Ms)} ms`,
  )
  console.log("")
  console.log(
    `2. Back-to-back closed code fences (${(f.incremental.bytes / 1024).toFixed(1)} KiB, ${f.incremental.chunks} chunks, ${f.incremental.blocks} final blocks):`,
  )
  console.log(
    `   incremental stream per-chunk : p50=${fmt(f.incremental.perChunk.p50Ms)} ms, p95=${fmt(f.incremental.perChunk.p95Ms)} ms`,
  )
  console.log(
    `   incremental stream total     : p50=${fmt(f.incremental.fullStream.p50Ms)} ms, p95=${fmt(f.incremental.fullStream.p95Ms)} ms`,
  )
  console.log(
    `   naive full re-parse per-chunk: p50=${fmt(f.naiveFullReparse.perChunk.p50Ms)} ms, p95=${fmt(f.naiveFullReparse.perChunk.p95Ms)} ms`,
  )
  console.log(
    `   naive full re-parse total    : p50=${fmt(f.naiveFullReparse.fullStream.p50Ms)} ms, p95=${fmt(f.naiveFullReparse.fullStream.p95Ms)} ms`,
  )
}
