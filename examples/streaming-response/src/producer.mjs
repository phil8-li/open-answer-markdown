// Seeded synthetic answer producer: multi-script Unicode, 500-row tables,
// typed blocks, forced surrogate/combining/fence cuts, and mid-stream rewrites.

export function createRng(seed = 1) {
  let s = (seed >>> 0) || 1
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const REGIONS = ["north", "south", "east", "west", "central"]
const STATUSES = ["steady", "rising", "alert", "nominal"]
const UNICODE = [
  "中文摘要：流式响应在断线重连后保持一致，标记 🚀 与组合字符 e\u0301 不丢失。",
  "ملخص عربي: يحافظ البث المتواصل على اتساق المستند مع 👩‍👩‍👧‍👦 و a\u0308.",
  "Mixed: cafe\u0301, naive\u0308, 👨‍💻 telemetry, 🏳️‍🌈 signal, [source](https://example.test/doc) [1].",
]

export function buildAnswerText({ seed = 1, targetChars = 3200, tableRows = 12, includeAll = true } = {}) {
  const rng = createRng(seed)
  const id = 100 + Math.floor(rng() * 900)
  const parts = [
    `# Regional Operations Report #${id}`,
    `Summary for cycle **${id}** with *incremental* delivery, \`seq-${id}\`, math \\(a*b + c\\) and [1]. ${UNICODE[0]}`,
  ]
  if (includeAll) {
    parts.push(
      `> [!WARNING] Queue latency crossed threshold [1] while checking \\(x_1 * x_2\\).`,
      "- [x] Verify replay log order\n  - [ ] Confirm split surrogate 🚀 recovery\n    1. Compare TypeScript and Swift\n    2. Keep unchanged DOM nodes",
      `${UNICODE[1]} ${UNICODE[2]}`,
      "$$\n\\sum_{i=1}^{n} r_i^2 = T_n\n$$",
      "```ts\nexport function checksum(seed = " + id + "): number {\n  return (seed * 2654435761) >>> 0\n}\n```",
      "```diff\n- timeoutMs: 1500\n+ timeoutMs: 4500\n```",
      "````md\nNested fence:\n```json\n{\"ok\":true}\n```\n````",
      `\`\`\`tools\nmetrics.query :: region=west\naudit.snapshot :: cycle=${id}\n\`\`\``,
      "```context\ndoc-101\ndoc-202\n```",
      "```chart\n" + JSON.stringify({ title: `Throughput #${id}`, kind: "bar", labels: ["Mon", "Tue", "Wed", "Thu"], series: [{ label: "req/s", values: [42, 58, 51, 67] }] }) + "\n```",
      "```insights\nP95 Latency :: 14 ms :: within budget :: [Inspect](https://example.test/latency)\n```",
      "```options\nKeep budget :: Continue standard rollout :: Lowest risk\nExpand region :: Add east cluster\n```",
      `\`\`\`embed\nid: report-${id}\nkind: dataset\ntitle: Synthetic Metrics Table\nbytes: 4096\n\`\`\``,
      `[^1]: Synthetic verification note for cycle ${id}.`,
    )
  }
  const rows = ["| Row | Region | Score | Status | Note |", "| --- | --- | --- | --- | --- |"]
  for (let i = 1; i <= tableRows; i++) {
    const val = (10 + ((i * 17 + seed) % 890) / 10).toFixed(1)
    const note = i % 25 === 0 ? "中文 🚀 e\u0301 العربية" : `sample-${i}`
    rows.push(`| ${i} | ${REGIONS[(i + seed) % 5]} | ${val} | ${STATUSES[(i * 3 + seed) % 4]} | ${note} |`)
  }
  parts.push("## Measurements\n\n" + rows.join("\n"))
  let text = parts.join("\n\n")
  for (let sec = 1; text.length < targetChars; sec++) {
    const rem = targetChars - text.length
    if (rem > 220 && sec % 2 === 1) {
      const n = Math.min(40, Math.max(2, Math.floor(rem / 52)))
      const chunk = [`### Batch ${sec}`, "", "| Id | Metric | Value |", "| --- | --- | --- |"]
      for (let j = 0; j < n; j++) chunk.push(`| ${sec * 100 + j} | m-${(sec * 100 + j) % 13} | ${(((sec * 100 + j) * 7 + seed) % 1000) / 10} |`)
      text += "\n\n" + chunk.join("\n")
    } else {
      text += `\n\n### Note ${sec}\n\n${UNICODE[sec % 3]} Cycle ${id} item ${sec} with **bold** and \`code-${sec}\`.`
    }
  }
  return text
}

function findTrickyCuts(text) {
  const cuts = new Set()
  for (let i = 0; i < text.length - 1 && cuts.size < 4; i++) {
    const c = text.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) cuts.add(i + 1)
  }
  const comb = text.indexOf("\u0301")
  if (comb > 0) cuts.add(comb)
  const fence = text.indexOf("```")
  if (fence >= 0 && fence + 2 < text.length) cuts.add(fence + 2)
  return [...cuts].sort((a, b) => a - b)
}

export function splitIntoPieces(text, rng, { minChunk = 1, maxChunk = 64, forceTrickyCuts = true } = {}) {
  const tricky = forceTrickyCuts ? findTrickyCuts(text) : []
  const out = []
  for (let pos = 0, ti = 0; pos < text.length;) {
    let next = pos + minChunk + Math.floor(rng() * Math.max(1, maxChunk - minChunk + 1))
    while (ti < tricky.length && tricky[ti] <= pos) ti++
    if (ti < tricky.length && tricky[ti] < next) next = tricky[ti++]
    out.push(text.slice(pos, Math.min(text.length, next)))
    pos = Math.min(text.length, next)
  }
  return out
}

export function generateAnswerSteps(options = {}) {
  const { seed = 1, rewrite = false, minChunk = 1, maxChunk = 64, forceTrickyCuts = true } = options
  const rng = createRng(seed * 7919 + 17)
  const baseText = buildAnswerText(options)
  const pieces = splitIntoPieces(baseText, rng, { minChunk, maxChunk, forceTrickyCuts })
  if (!rewrite || pieces.length < 6) {
    return { steps: pieces.map((text) => ({ kind: "delta", text })), finalText: baseText, rewriteStep: -1 }
  }
  const at = Math.max(2, Math.floor(pieces.length * (0.4 + rng() * 0.25)))
  const prefix = pieces.slice(0, at).join("")
  const rest = pieces.slice(at)
  const pEnd = prefix.indexOf("\n\n")
  const revised = pEnd > 0
    ? `${prefix.slice(0, pEnd)}\n\n> [!NOTE] Revised early section after verification (seed ${seed}).\n\n${prefix.slice(pEnd + 2)}`
    : `# Revised Report (${seed})\n\n${prefix}`
  return {
    steps: [...pieces.slice(0, at).map((text) => ({ kind: "delta", text })), { kind: "rewrite", text: revised }, ...rest.map((text) => ({ kind: "delta", text }))],
    finalText: revised + rest.join(""),
    rewriteStep: at,
  }
}
