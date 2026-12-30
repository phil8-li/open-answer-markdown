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
  (pick) => `***${pick(UNICODE_WORDS)}***`,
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

function makeChunkCuts(markdown, rand) {
  const codePoints = Array.from(markdown)
  if (codePoints.length === 0) return [0]
  const chunkCount = 3 + Math.floor(rand() * 10)
  const cuts = new Set()
  for (let c = 0; c < chunkCount; c++) {
    const cpIndex = 1 + Math.floor(rand() * Math.max(1, codePoints.length - 1))
    cuts.add(cpIndex)
  }
  cuts.add(codePoints.length)
  return [...cuts].sort((a, b) => a - b)
}

/**
 * Generates a four-kind deterministic parity corpus (valid, invalid, truncated,
 * random) covering control characters, combining marks after delimiters,
 * 17-digit and large JSON numbers, trailing commas, duplicate keys, and nested
 * 3-to-5-backtick fences.
 */
export function generateParityCorpus({ each = 3000, seed = 20261223 } = {}) {
  const rand = mulberry32(seed)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const times = (min, max, make) =>
    Array.from({ length: min + Math.floor(rand() * (max - min + 1)) }, make)

  const words = [
    "revenue",
    "café",
    "cafe\u0301",
    "東京",
    "한국어",
    "👩‍💻",
    "🇫🇷",
    "🚀",
    "𐐀",
    "Αλφα",
    "naïve",
    "Q3-2026",
    "x_1",
    "العربية",
    "नमस्ते",
  ]
  const word = () => pick(words)
  const inline = () =>
    pick([
      word,
      word,
      () => `**${word()}**`,
      () => `*${word()}*`,
      () => `\`${word()}\``,
      () => `[${word()}](https://example.com/${pick(["a", "b?q=1"])})`,
      () => `[${word()}](ref:doc-${pick(["a", "b"])})`,
      () => `${word()}*${word()}`,
      () => `[${pick([1, 2, 3])}]`,
    ])()
  const line = () => times(2, 6, inline).join(" ")
  const number = () =>
    pick([
      0,
      1,
      -1,
      12.5,
      0.1,
      0.009363354416564107,
      123456789012345680000,
      1e21,
      1.5e-7,
      123456789.123,
      9007199254740991,
      -0.5,
      +(rand() * 1000).toFixed(3),
      rand(),
    ])

  const nestedFence = () => {
    const outerLen = pick([4, 5])
    const innerLen = outerLen - 1
    const outer = "`".repeat(outerLen)
    const inner = "`".repeat(innerLen)
    const inner2 = "`".repeat(Math.max(3, innerLen - 1))
    return `${outer}markdown\n${inner}ts\nconst x = "${word()}"\n${inner}\n${inner2}\n${word()}\n${inner2}\n${outer}`
  }

  const chart = () => {
    const labels = times(1, 4, word)
    return (
      "```chart\n" +
      JSON.stringify({
        title: line(),
        kind: pick(["bar", "line", "area", ["bar"]]),
        labels,
        series: times(1, 2, () => ({ label: word(), values: labels.map(number) })),
      }) +
      "\n```"
    )
  }

  const block = () =>
    pick([
      () => `${pick(["#", "##", "###"])} ${line()}`,
      () => `**${word()}:**`,
      line,
      () => times(1, 3, line).join("\n"),
      () => times(1, 4, () => `${pick(["-", "*", "•"])} ${line()}`).join("\n"),
      () => times(1, 4, (_, i) => `${i + 1}${pick([".", ")"])} ${line()}`).join("\n"),
      () => times(1, 3, () => `> ${line()}`).join("\n"),
      () => "---",
      () => ["| A | B |", "| -- | :-: |", ...times(1, 3, () => `| ${inline()} | ${inline()} |`)].join("\n"),
      () => ["A | B", "--- | :-:", ...times(1, 3, () => `${inline()} | ${inline()}`)].join("\n"),
      () => `\`\`\`${pick(["", "ts", "c++"])}\n${times(1, 3, line).join("\n")}\n\`\`\``,
      nestedFence,
      chart,
      () =>
        "```options\n" +
        times(1, 3, () => `${word()} :: ${word()}${pick(["", " :: why"])}`).join("\n") +
        "\n```",
      () =>
        "```insights\n" +
        pick([
          () => `${word()} :: 12% :: note :: [Open](https://example.com)`,
          () => JSON.stringify([{ label: word(), value: "1", description: word() }]),
        ])() +
        "\n```",
      () => `\`\`\`tools\nsearch :: ${word()}\n\`\`\``,
      () => "```context\ndoc-1\n- person-a.b\ncustom:x\nother\n```",
    ])()

  const valid = () => times(1, 6, block).join("\n\n")

  const breakers = [
    '```chart\n{"title":"T"\n```',
    '```chart\n{"title":" ","kind":"bar","labels":["a"],"series":[]}\n```',
    '```chart\n{"title":"A","kind":"bar","labels":["a",],"series":[{"label":"s","values":[1]}]}\n```',
    '```chart\n{"title":"A","title":"B","kind":"bar","labels":["a"],"series":[{"label":"s","values":[1]}]}\n```',
    '```chart\n{"title":"A","kind":"bar","labels":["a"],"series":[{"label":"s","values":[0.009363354416564107]}]}\n```',
    '```chart\n{"title":"A","kind":"bar","labels":["a"],"series":[{"label":"s","values":[123456789012345680000]}]}\n```',
    '```chart\n{"title":"A","kind":"bar","labels":["a"],"series":[{"label":"s","values":[1e400]}]}\n```',
    '```chart\n{"title":"A","kind":"bar","labels":["a"],"series":[{"label":"s","values":[-0.0]}]}\n```',
    '```chart\n\ufeff{"title":"A","kind":"bar","labels":["a"],"series":[{"label":"s","values":[1]}]}\n```',
    '```insights\n[{"label":"A","value":"1"},]\n```',
    '```insights\n{"label":"a","value":"1","value":"2"}\n```',
    '```insights\n[{"label":1}]\n```',
    "```options\n:: x\n```",
    "```options\nA ::\u0301 B\n```",
    "```tools\nA::\u0301b\n```",
    "| A | B |\n| - | - |\n| 1 |",
    "| A | B |\n| -- |\n",
    "a|\u0301b\n--|--\n1|\u03012",
    "# a\u0085b",
    "# a\u000bb",
    "> a\fb",
    "-\ufeffx",
    "#\ufeffx",
    "```\u0085js\nx\n```",
    "a\n\u0301b",
    "a\r\n\u0301b",
    "a\rb",
    "```\nx\n```\u0301\ny",
    "[a](ref:\u0301x)",
    "````md\n```js\nunclosed\n```",
    "`````md\n````\nx\n````\n`````",
    "**open",
    "[a](b",
    "`code",
    "#no space",
    "1.no space",
    "```js\nunclosed",
    "](",
    "\\*\\[x](y)",
    "*a **b*",
  ]

  const invalid = () =>
    times(1, 5, () => (rand() < 0.6 ? pick(breakers) : block())).join(pick(["\n", "\n\n", "\r\n", "\r"]))

  const truncated = () => {
    const points = Array.from(valid())
    return points.slice(0, Math.floor(rand() * points.length)).join("")
  }

  const atoms = [
    "*",
    "**",
    "***",
    "`",
    "```",
    "````",
    "`````",
    "~~~",
    "~~~\n",
    "[",
    "]",
    "(",
    ")",
    "](",
    "\\",
    " ",
    "\t",
    "\n",
    "\n\n",
    "\r\n",
    "\r",
    "|",
    "> ",
    ">",
    "- ",
    "* ",
    "1. ",
    "-\n",
    "1.\n",
    "# ",
    "```chart\n",
    "```options\n",
    "```insights\n",
    "::",
    "--",
    "---",
    "|--|--|\n",
    "a",
    "é",
    "🚀",
    "\u0301",
    "\u200d",
    "\u00a0",
    "\u3000",
    "\ufeff",
    "\u000b",
    "\u000c",
    "\u0085",
    "\u2028",
    "ref:",
    "https://a.b",
    "https://a.b/(c). ",
    "0",
    ":",
    "{",
    "}",
    '"',
    ",",
  ]
  const random = () => times(1, 40, () => pick(atoms)).join("")

  const out = []
  const makers = [
    ["valid", valid],
    ["invalid", invalid],
    ["truncated", truncated],
    ["random", random],
  ]
  for (const [kind, make] of makers) {
    for (let i = 0; i < each; i++) {
      const markdown = make()
      const streaming = kind === "truncated" || rand() < 0.5
      out.push({
        name: `${kind}-${String(i).padStart(5, "0")}`,
        kind,
        markdown,
        streaming,
        chunkCuts: makeChunkCuts(markdown, rand),
      })
    }
  }
  return out
}

function parsePositiveIntArg(raw, flag) {
  if (raw === undefined || !/^[1-9]\d*$/.test(raw)) {
    console.error(`Invalid ${flag} value: ${raw ?? "(missing)"} (expected a positive integer)`)
    process.exit(1)
  }
  const n = Number(raw)
  if (!Number.isSafeInteger(n) || n <= 0) {
    console.error(`Invalid ${flag} value: ${raw} (expected a positive safe integer)`)
    process.exit(1)
  }
  return n
}

function parseSeedArg(raw) {
  if (raw === undefined || raw.trim() === "" || !Number.isSafeInteger(Number(raw))) {
    console.error(`Invalid --seed value: ${raw ?? "(missing)"} (expected an integer)`)
    process.exit(1)
  }
  return Number(raw)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let count = 250
  let each = 3000
  let seed = undefined
  let parity = false
  let outPath = null
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === "--parity") parity = true
    else if (arg === "--count") count = parsePositiveIntArg(args[++i], "--count")
    else if (arg === "--each") each = parsePositiveIntArg(args[++i], "--each")
    else if (arg === "--seed") seed = parseSeedArg(args[++i])
    else if (arg === "--out") {
      outPath = args[++i]
      if (!outPath) {
        console.error("Missing path after --out")
        process.exit(1)
      }
    }
  }
  if (parity) {
    const raw = generateParityCorpus({ each, seed: seed ?? 20261223 })
    const lines = raw.map(({ name, markdown, streaming }) =>
      JSON.stringify({
        name,
        markdown,
        streaming,
        blocks: JSON.parse(JSON.stringify(parseAnswerMarkdown(markdown, { streaming }))),
      }),
    )
    const json = "[\n" + lines.join(",\n") + "\n]\n"
    if (outPath) {
      writeFileSync(outPath, json)
      console.log(`Wrote ${lines.length} parity corpus cases (${each} each) to ${outPath}`)
    } else {
      console.log(`Generated ${lines.length} deterministic parity corpus cases (pass --out <path> to write JSON).`)
    }
  } else {
    const cases = generateDifferentialCorpus(count, seed).map(({ name, markdown, streaming }) => ({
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
}
