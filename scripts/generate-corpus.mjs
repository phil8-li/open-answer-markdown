import { writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parseAnswerMarkdown } from "../dist/index.js"

/**
 * Deterministic PRNG (Mulberry32) so differential corpora are 100% reproducible.
 */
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

const UNICODE_WORDS = [
  "café",
  "cafe\u0301",
  "报告*open",
  "\\[escaped](https://example.org)",
  "👨🏽‍💻",
  "résumé",
  "naïve",
  "東京",
  "季度报告",
  "한국어",
  "Αλφα",
  "🚀",
  "👩‍💻",
  "🇫🇷",
  "📊",
  "metrics",
  "latency",
  "revenue",
  "Q3-2026",
]

const INLINE_SNIPPETS = [
  (pick) => `**${pick(UNICODE_WORDS)}**`,
  (pick) => `*${pick(UNICODE_WORDS)}*`,
  (pick) => `\`${pick(UNICODE_WORDS)}\``,
  (pick) => `[${pick(UNICODE_WORDS)}](https://example.com/${pick(["a", "b", "q3"])})`,
  (pick) => `[${pick(UNICODE_WORDS)}](ref:doc-${pick(["alpha", "beta", "q3"])})`,
  (pick) => `**${pick(UNICODE_WORDS)}** and **${pick(UNICODE_WORDS)}**`,
  (pick) => `2*3=${pick(["6", "12"])} and \\*literal\\*`,
  (pick) => `open **${pick(UNICODE_WORDS)}`,
  (pick) => `pending [${pick(UNICODE_WORDS)}](https://example.com/part`,
  (pick) => `inline \`code_${pick(["1", "2"])}`,
]

function makeParagraph(pick) {
  const count = 2 + Math.floor(pick.rand() * 3)
  const parts = []
  for (let i = 0; i < count; i++) {
    parts.push(pick(INLINE_SNIPPETS)(pick))
  }
  return parts.join(" ")
}

function makeHeading(pick) {
  const kind = Math.floor(pick.rand() * 4)
  if (kind === 0) return `# ${pick(UNICODE_WORDS)} ${pick(UNICODE_WORDS)}`
  if (kind === 1) return `## ${pick(UNICODE_WORDS)} **${pick(UNICODE_WORDS)}**`
  if (kind === 2) return `### ${pick(UNICODE_WORDS)} | ${pick(UNICODE_WORDS)}`
  return `**${pick(UNICODE_WORDS)} ${pick(UNICODE_WORDS)}:**`
}

function makeList(pick) {
  const ordered = pick.rand() > 0.5
  const count = 1 + Math.floor(pick.rand() * 3)
  const lines = []
  for (let i = 0; i < count; i++) {
    const prefix = ordered ? `${i + 1}. ` : `${pick(["- ", "* ", "• "])}`
    lines.push(`${prefix}${pick(UNICODE_WORDS)} ${pick(INLINE_SNIPPETS)(pick)}`)
  }
  return lines.join("\n")
}

function makeQuote(pick) {
  const count = 1 + Math.floor(pick.rand() * 2)
  const lines = []
  for (let i = 0; i < count; i++) {
    lines.push(`> ${pick(UNICODE_WORDS)} ${pick(INLINE_SNIPPETS)(pick)}`)
  }
  return lines.join("\n")
}

function makeTable(pick) {
  const rows = 1 + Math.floor(pick.rand() * 3)
  const lines = [
    `| ${pick(UNICODE_WORDS)} | ${pick(UNICODE_WORDS)} |`,
    `| --- | --- |`,
  ]
  for (let i = 0; i < rows; i++) {
    const trailingPipe = i === rows - 1 && pick.rand() > 0.6 ? "" : " |"
    lines.push(`| ${pick(UNICODE_WORDS)} | ${pick(INLINE_SNIPPETS)(pick)}${trailingPipe}`)
  }
  return lines.join("\n")
}

function makeCodeFence(pick, closed) {
  const lang = pick(["", "ts", "swift", "c++", "json", "chart-draft"])
  const lineCount = 1 + Math.floor(pick.rand() * 4)
  const body = []
  for (let i = 0; i < lineCount; i++) {
    body.push(`  const v${i} = "${pick(UNICODE_WORDS)}"`)
  }
  return closed ? `\`\`\`${lang}\n${body.join("\n")}\n\`\`\`` : `\`\`\`${lang}\n${body.join("\n")}`
}

function makeChartFence(pick, valid) {
  if (valid) {
    const kind = pick(["bar", "line", "area", "pie"])
    const payload = {
      title: `${pick(UNICODE_WORDS)} chart`,
      kind,
      labels: [pick(UNICODE_WORDS), pick(UNICODE_WORDS)],
      series: [{ label: "S1", values: [10, 25] }],
    }
    return `\`\`\`chart\n${JSON.stringify(payload)}\n\`\`\``
  }
  const badVariant = Math.floor(pick.rand() * 4)
  if (badVariant === 0) return "```chart\n{\"title\":\"Bad\",\"kind\":\"bar\",\"labels\":[],\"series\":[{\"label\":\"S\",\"values\":[]}]}\n```"
  if (badVariant === 1) return "```chart\n{\"title\":\"Bad\",\"kind\":\"pie\",\"labels\":[\"A\"],\"series\":[{\"label\":\"S\",\"values\":[-1]}]}\n```"
  if (badVariant === 2) return "```chart\n{\"title\":\"Partial\""
  return "```chart\nnot-json\n```"
}

function makeSpecialFence(pick) {
  const kind = pick(["options", "insights", "tools", "context"])
  if (kind === "options") {
    return `\`\`\`options\n${pick(UNICODE_WORDS)} :: Do ${pick(UNICODE_WORDS)} :: Best choice\nAlt :: Second option\n\`\`\``
  }
  if (kind === "insights") {
    return `\`\`\`insights\n${pick(UNICODE_WORDS)} :: +12% :: ${pick(UNICODE_WORDS)} :: [View](https://example.com/i)\n\`\`\``
  }
  if (kind === "tools") {
    return `\`\`\`tools\nlookup :: ${pick(UNICODE_WORDS)}\n\`\`\``
  }
  return `\`\`\`context\ndoc-${pick(["alpha", "beta", "123"])}\ncustom:${pick(["x", "y"])}\n\`\`\``
}

const GENERATORS = [
  (pick) => makeHeading(pick),
  (pick) => makeParagraph(pick),
  (pick) => makeList(pick),
  (pick) => makeQuote(pick),
  (pick) => makeTable(pick),
  () => "---",
  (pick) => makeCodeFence(pick, true),
  (pick) => makeChartFence(pick, true),
  (pick) => makeChartFence(pick, false),
  (pick) => makeSpecialFence(pick),
]

/**
 * Generates deterministic synthetic Markdown documents with chunk boundaries for
 * differential testing (streaming incremental vs full streaming parse, and
 * optional JSON export for Swift parity runs).
 */
export function generateDifferentialCorpus(count = 250, seed = 0x5eed2026) {
  const rand = mulberry32(seed)
  const pick = (arr) => arr[Math.floor(rand() * arr.length)]
  pick.rand = rand

  const corpus = []
  for (let idx = 0; idx < count; idx++) {
    const blockCount = 2 + Math.floor(rand() * 5)
    const parts = []
    for (let b = 0; b < blockCount; b++) {
      // Allow an unclosed fence as the final block on some cases
      if (b === blockCount - 1 && rand() < 0.15) {
        parts.push(makeCodeFence(pick, false))
      } else {
        parts.push(pick(GENERATORS)(pick))
      }
    }
    const useCRLF = rand() < 0.2
    const eol = useCRLF ? "\r\n" : "\n"
    let markdown = ""
    for (let b = 0; b < parts.length; b++) {
      if (b > 0) {
        // Mix blank-line separators and immediate single-newline transitions (no blank line)
        const sep = rand() < 0.6 ? eol + eol : eol
        markdown += sep
      }
      markdown += useCRLF ? parts[b].replace(/\n/g, "\r\n") : parts[b]
    }
    if (rand() < 0.25) markdown += eol

    // Deterministic chunk split points aligned on code points
    const codePoints = Array.from(markdown)
    const chunkCount = 4 + Math.floor(rand() * 12)
    const cuts = new Set()
    for (let c = 0; c < chunkCount; c++) {
      const cpIndex = 1 + Math.floor(rand() * Math.max(1, codePoints.length - 1))
      cuts.add(cpIndex)
    }
    cuts.add(codePoints.length)
    const sortedCuts = [...cuts].sort((a, b) => a - b)

    const streaming = idx % 2 === 0
    corpus.push({
      name: `corpus-${String(idx).padStart(3, "0")}`,
      markdown,
      streaming,
      chunkCuts: sortedCuts,
    })
  }
  return corpus
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let count = 250
  let outPath = null
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--count" && args[i + 1]) count = Number(args[++i])
    if (args[i] === "--out" && args[i + 1]) outPath = args[++i]
  }
  const cases = generateDifferentialCorpus(count).map(({ name, markdown, streaming }) => ({
    name,
    markdown,
    streaming,
    blocks: JSON.parse(JSON.stringify(parseAnswerMarkdown(markdown, { streaming }))),
  }))
  const json = JSON.stringify(cases, null, 2)
  if (outPath) {
    writeFileSync(outPath, json + "\n")
    console.log(`Wrote ${cases.length} differential corpus cases to ${outPath}`)
  } else {
    console.log(`Generated ${cases.length} deterministic differential corpus cases (pass --out <path> to write JSON).`)
  }
}
