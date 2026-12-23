import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import * as current from "./dist/index.js"

// Optional external build, not a dependency of this checkout. Use the same
// pre-generated input chunks and check the final AST outside each timed run.
const baseline = process.argv[2] ? await import(pathToFileURL(resolve(process.argv[2]))) : null
const warmups = 3
const samples = 11
const chunks = 200

function buildMixed(kib) {
  const parts = []
  let bytes = 0
  let i = 0
  while (bytes < kib * 1024) {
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

function percentile(values, p) {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.ceil(sorted.length * p) - 1]
}

function benchmark(name, api, mode, text, inputs, expected, before) {
  const totals = []
  const latencies = []
  for (let run = -warmups; run < samples; run++) {
    const stream = api.createAnswerMarkdownStream({ streaming: true })
    const times = []
    let result
    const start = performance.now()
    if (mode === "parse") {
      result = api.parseAnswerMarkdown(text)
    } else {
      for (const { prefix, delta } of inputs) {
        const t = performance.now()
        if (mode === "call") result = stream(prefix)
        if (mode === "push") result = stream.push(prefix)
        if (mode === "diff") result = stream.diff(prefix)
        if (mode === "append") result = stream.append(delta)
        times.push(performance.now() - t)
      }
    }
    const total = performance.now() - start
    assert.deepEqual(result.blocks ?? result, expected)
    if (run >= 0) {
      totals.push(total)
      latencies.push(...times)
    }
  }
  const median = percentile(totals, 0.5)
  const stats = {
    case: name, mode, n: totals.length, p50Ms: +median.toFixed(3),
    p95Ms: totals.length >= 20 ? +percentile(totals, 0.95).toFixed(3) : undefined,
    maxMs: +Math.max(...totals).toFixed(3), chunkN: latencies.length || undefined,
    chunkP50Ms: latencies.length ? +percentile(latencies, 0.5).toFixed(4) : undefined,
    chunkP95Ms: latencies.length >= 20 ? +percentile(latencies, 0.95).toFixed(4) : undefined,
    chunkP99Ms: latencies.length >= 100 ? +percentile(latencies, 0.99).toFixed(4) : undefined,
    chunkMaxMs: latencies.length ? +Math.max(...latencies).toFixed(4) : undefined,
    speedup: before ? +(before / median).toFixed(2) : undefined,
  }
  console.log(JSON.stringify(stats))
  return median
}

console.log({ node: process.version, warmups, samples, chunks, baseline: process.argv[2] ?? "none" })
for (const [name, text] of [
  ["mixed-100", buildMixed(100)], ["mixed-500", buildMixed(500)],
  ["fences-100", buildClosedFences100KiB()],
]) {
  const expected = current.parseAnswerMarkdown(text, { streaming: true })
  const chars = Array.from(text)
  const inputs = []
  let start = 0
  let prefix = ""
  for (let i = 1; i <= chunks; i++) {
    const end = Math.floor((i * chars.length) / chunks)
    const delta = chars.slice(start, end).join("")
    prefix += delta
    inputs.push({ prefix, delta })
    start = end
  }
  console.log({ name, bytes: Buffer.byteLength(text), blocks: expected.length })
  const before = baseline && benchmark("before-" + name, baseline, "call", text, inputs, expected)
  for (const mode of ["call", "push", "diff", "append"]) {
    benchmark(name, current, mode, text, inputs, expected, before)
  }
  if (name === "mixed-500") {
    const final = current.parseAnswerMarkdown(text)
    const prior = baseline && benchmark("before-" + name, baseline, "parse", text, inputs, final)
    benchmark(name, current, "parse", text, inputs, final, prior)
  }
}

// Optional retained-heap check. Generate each growing snapshot in the loop;
// prebuilt prefixes would themselves keep all historical strings alive.
if (global.gc) {
  function heap() {
    global.gc()
    return process.memoryUsage().heapUsed
  }
  function retained(name, api, mode) {
    const part = "héllo 🚀 world long text ".repeat(100) + "\n\n"
    const start = heap()
    const stream = api.createAnswerMarkdownStream({ streaming: true })
    let text = ""
    for (let i = 0; i < chunks; i++) {
      text += part
      if (mode === "call") stream(text)
      if (mode === "push") stream.push(text)
      if (mode === "append") stream.append(part)
    }
    const retainedMiB = (heap() - start) / (1024 * 1024)
    assert.equal(stream(text).length, chunks) // keep the parser alive across GC
    console.log({ name, mode, chars: text.length, retainedMiB: +retainedMiB.toFixed(3) })
  }
  if (baseline) retained("before", baseline, "call")
  retained("after", current, "push")
  retained("after", current, "append")
  for (let batch = 1; batch <= 3; batch++) {
    const start = heap()
    for (let i = 0; i < 1000; i++) {
      const stream = current.createAnswerMarkdownStream()
      stream.append(`# ${i}\n\n${"test ".repeat(2000)}\n\n`)
      stream.append("tail")
    }
    console.log({ batch, sessions: 1000, retainedBytes: heap() - start })
  }
}
