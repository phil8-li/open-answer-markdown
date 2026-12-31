import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, extname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { generateParityCorpus } from "./generate-corpus.mjs"
import { generateDocumentInputs } from "./generate-document-corpus.mjs"

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, "..")
const DEFAULT_SAMPLES_PATH = join(ROOT, "Tests", "AnswerMarkdownTests", "parity-samples.json")

export function utcDateSeed(now = new Date()) {
  const y = String(now.getUTCFullYear()).padStart(4, "0")
  const m = String(now.getUTCMonth() + 1).padStart(2, "0")
  const d = String(now.getUTCDate()).padStart(2, "0")
  return Number(`${y}${m}${d}`)
}

function foldSeed32(seed) {
  const n = Math.abs(Math.trunc(seed))
  const hi = Math.floor(n / 0x100000000) >>> 0
  const lo = n >>> 0
  return (hi ^ lo ^ 0x9e3779b9) >>> 0
}

function mulberry32(seed) {
  let a = foldSeed32(seed)
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function parseArgs(argv = process.argv.slice(2)) {
  let seed = utcDateSeed()
  let count = 500
  let cuts = 3
  let outSamples = DEFAULT_SAMPLES_PATH
  let tsModule = join(ROOT, "dist", "index.js")
  let maxShrink = 25
  let maxSamples = null

  const parsePositiveInt = (raw, flag) => {
    if (raw === undefined || !/^[1-9]\d*$/.test(raw)) {
      throw new Error(`Invalid ${flag} value: ${raw ?? "(missing)"} (expected a positive integer)`)
    }
    const n = Number(raw)
    if (!Number.isSafeInteger(n) || n <= 0) {
      throw new Error(`Invalid ${flag} value: ${raw} (expected a positive safe integer)`)
    }
    return n
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--seed") {
      const raw = argv[++i]
      if (raw === undefined || raw.trim() === "" || !/^-?\d+$/.test(raw.trim())) {
        throw new Error(`Invalid --seed value: ${raw ?? "(missing)"} (expected an integer or YYYYMMDD)`)
      }
      const n = Number(raw.trim())
      if (!Number.isSafeInteger(n)) {
        throw new Error(`Invalid --seed value: ${raw} (expected a safe integer)`)
      }
      seed = n
    } else if (arg === "--count") {
      count = parsePositiveInt(argv[++i], "--count")
    } else if (arg === "--cuts") {
      cuts = parsePositiveInt(argv[++i], "--cuts")
    } else if (arg === "--out-samples" || arg === "--out") {
      const raw = argv[++i]
      if (!raw) throw new Error(`Missing path after ${arg}`)
      const resolved = resolve(process.cwd(), raw)
      if (arg === "--out" && extname(resolved) !== ".json") {
        outSamples = join(resolved, "parity-samples.json")
      } else {
        outSamples = resolved
      }
    } else if (arg === "--ts-module") {
      const raw = argv[++i]
      if (!raw) throw new Error("Missing path after --ts-module")
      tsModule = resolve(process.cwd(), raw)
    } else if (arg === "--max-shrink") {
      maxShrink = parsePositiveInt(argv[++i], "--max-shrink")
    } else if (arg === "--max-samples") {
      maxSamples = parsePositiveInt(argv[++i], "--max-samples")
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: node scripts/parity-fuzz.mjs [--seed <int|YYYYMMDD>] [--count <n>] [--cuts <k>] [--out-samples <path>] [--max-shrink <n>] [--max-samples <n>]",
      )
      process.exit(0)
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }

  return { seed, count, cuts, outSamples, tsModule, maxShrink, maxSamples }
}

/**
 * Exact JSON value equality matching UTF-16 code units for strings and normalized zero for numbers.
 */
export function exactEqual(a, b) {
  if (a === b) return true
  if (typeof a === "number" && typeof b === "number") {
    const na = a === 0 ? 0 : a
    const nb = b === 0 ? 0 : b
    return Object.is(na, nb)
  }
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (!exactEqual(a[i], b[i])) return false
    }
    return true
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!exactEqual(a[key], b[key])) return false
  }
  return true
}

function stripNode(node) {
  const out = {
    key: node.key,
    settled: node.settled,
    block: JSON.parse(JSON.stringify(node.block)),
  }
  if (node.indent) out.indent = node.indent
  if (node.marks && node.marks.length > 0) {
    out.marks = node.marks.map((m) =>
      m.number !== undefined ? { indent: m.indent, number: m.number } : { indent: m.indent },
    )
  }
  if (node.info !== undefined) out.info = node.info
  if (node.dropped) out.dropped = node.dropped
  return out
}

export function stripSnapshot(snapshot) {
  return {
    withheld: snapshot.withheld,
    finished: snapshot.finished,
    nodes: snapshot.nodes.map(stripNode),
  }
}

function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * Generates diverse random Markdown answers covering headings, bold-lines, lists,
 * tables with/without outer pipes, backtick/tilde/data fences, quotes, callouts,
 * links with brackets/parens/stars, bare URLs, formulas, citations, escapes,
 * unicode/emoji/CJK/combining marks, CRLF/LF/CR, and long open-tail cases.
 */
export function generateParityAnswers({ count = 500, seed = 20261231, cutsPerAnswer = 3 } = {}) {
  const rand = mulberry32(seed)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const times = (min, max, fn) =>
    Array.from({ length: min + Math.floor(rand() * (max - min + 1)) }, (_, idx) => fn(idx))

  const parityEach = Math.max(1, Math.ceil((count * 0.25) / 4))
  const parityBatch = generateParityCorpus({ each: parityEach, seed: foldSeed32(seed + 11) })
  const docCount = Math.max(1, Math.ceil(count * 0.3))
  const docBatch = generateDocumentInputs({ count: docCount, seed: foldSeed32(seed + 29) })

  const words = [
    "rain",
    "trail",
    "café",
    "cafe\u0301",
    "e\u0301\u0301",
    "東京",
    "季度报告",
    "한국어",
    "العربية",
    "नमस्ते",
    "שלום",
    "Αλφα",
    "🚀",
    "👩‍💻",
    "👨🏽‍💻",
    "👨‍👩‍👧‍👦",
    "🇫🇷",
    "𐐀",
    "क\u094D\u0937",
    "\u1112\u1161\u11AB",
    "Q4-2026",
    "x_1",
  ]
  const word = () => pick(words)

  const richInline = () =>
    pick([
      word,
      () => `**${word()}**`,
      () => `*${word()}*`,
      () => `***${word()} ${word()}***`,
      () => `\`${word()}\\|\``,
      () => `[${word()}](https://example.com/${pick(["a", "docs_(v2)/intro", "a*b", "p(1)*q(2)"])})`,
      () => `[${word()} [${word()}]](https://example.com/nested_(1))`,
      () => `**[${word()}](https://example.com/${pick(["a*b", "x_(y)*z"])})**`,
      () => `*[${word()}](https://example.com/${pick(["a*b", "c"])})*`,
      () => `***[${word()}](https://example.com/a*b)***`,
      () => `[${word()}](ref:doc-${pick(["alpha", "beta", "42"])})`,
      () => `https://example.com/${pick(["path", "a_(b).", "q?x=1&y=2", "cjk。"])}`,
      () => `HTTP://a.example/${pick(["x", "y_(z),", "w)"])}`,
      () => `\\(${word()} * ${word()}\\)`,
      () => `$$${word()} + ${word()}$$`,
      () => `[${pick([0, 1, "01", 42, 999, 1000])}]`,
      () => `[${pick([1, 2])}][${pick([3, 4])}]`,
      () => `[^${pick(["1", "fn-a", "note_2"])}]`,
      () => `\\*${word()}\\* and \\\\*${word()}`,
      () => `\\[${word()}](https://example.org/esc) \\(${word()}`,
      () => `open **${word()}`,
      () => `open [${word()}](https://example.com/part_(1`,
      () => `open \\(${word()} * ${word()}`,
      () => `open \`${word()} | ${word()}`,
    ])()

  const richLine = () => times(1, 5, richInline).join(" ")

  const richBlock = () =>
    pick([
      () => `${pick(["#", "##", "###", "####"])} ${richLine()}`,
      () => `**${word()} ${word()}:**`,
      () => `**${word()}**`,
      () => `**[${word()}](https://example.com/h_(1))**`,
      () => richLine(),
      () => times(2, 3, richLine).join("\n"),
      () =>
        times(
          1,
          4,
          () =>
            `${pick(["", "  ", "    ", "\t"])}${pick(["- ", "* ", "• ", "- [ ] ", "- [x] "])}${
              rand() < 0.15 ? "" : richLine()
            }`,
        ).join("\n"),
      () =>
        times(
          1,
          4,
          (i) => `${pick(["", "  ", "    "])}${i + pick([1, 1, 7])}${pick([".", ")"])}${rand() < 0.15 ? "" : " " + richLine()}`,
        ).join("\n"),
      () =>
        `> ${pick(["[!NOTE]", "[!TIP]", "[!WARNING]", "[!IMPORTANT]", "[!CAUTION]", ""])}${
          rand() < 0.5 ? "\n> " : " "
        }${richLine()}`,
      () => `> [!NOTE]\n> *[${word()}](https://example.com/a*b)`,
      () => pick(["---", "***", "_ _ _"]),
      () =>
        [
          `| ${word()} | ${word()} | ${word()} |`,
          `| --- | :-: | --: |`,
          ...times(1, 3, () => `| ${richInline()} | ${richInline()} | ${pick(["", richInline()])} |`),
        ].join("\n"),
      () =>
        [
          `${word()} | ${word()}`,
          `--- | :-:`,
          ...times(1, 3, () => `${richInline()} | ${richInline()}`),
        ].join("\n"),
      () =>
        `${pick(["```", "````", "`````"])}${pick(["", "ts", "ts title=demo", "diff", "embed", "c++"])}\n${times(
          1,
          3,
          () => pick([richLine(), "```js", "~~~", `const x = "${word()}"`]),
        ).join("\n")}\n${pick(["```", "````", "`````"])}`,
      () =>
        `${pick(["~~~", "~~~~"])}${pick(["", "js", "tools", "a`b"])}\n${richLine()}\n\`\`\`\n${pick(["~~~", "~~~~"])}`,
      () => `$$\n${word()} * ${word()} + \\alpha\n$$`,
      () => `\\[\n${word()} + ${word()}\n\\]`,
      () =>
        "```chart\n" +
        JSON.stringify({
          title: `${word()} chart`,
          kind: pick(["bar", "line", "area", "pie", ["bar"]]),
          labels: [word(), word()],
          series: [{ label: word(), values: [0, 12.5] }],
        }) +
        "\n```",
      () =>
        "```options\n" +
        times(1, 2, () => pick([`${word()} :: ${word()} :: why`, `${word()} :: ${word()}`, ":: bad"])).join("\n") +
        "\n```",
      () =>
        "```insights\n" +
        pick([
          () => `${word()} :: +14% :: ${word()} :: [View](https://example.com/i)`,
          () => JSON.stringify([{ label: word(), value: "42", description: word() }]),
          () => '[{"label":1}]',
        ])() +
        "\n```",
      () => `\`\`\`tools\n${pick([`lookup :: ${word()}`, "search", "bad ::"])}\n\`\`\``,
      () => `\`\`\`context\ndoc-${pick(["1", "alpha"])}\nrejected-id\nperson-${pick(["sam", "lee"])}\n\`\`\``,
    ])()

  const makeOpenTailAnswer = () => {
    const pad = pick([
      "plain text ".repeat(30),
      "é漢🚀 cafe\u0301 ".repeat(26),
      "word ".repeat(65),
    ])
    const start = pick([
      "Words **[site](",
      "Words *[site](",
      "**[a](",
      "| a | b |\n| --- | --- |\n| 1 | \\(",
      "| a | b |\n| --- | --- |\n| ",
      "- ",
      "> [!NOTE]\n> *[",
      "Words `",
      "Words $$",
      "Words \\(",
      "````md\n",
      "~~~js\n",
    ])
    const end = pick([
      "*b)** more",
      "*b)* more",
      "\\) **done**",
      "$$ end",
      "**:\n",
      "` *x* [g](https://example.com/h_(1))",
      " | *tail* |",
      "\r\n```\r\nEnd",
      "\n~~~\nAfter",
      "e\u0301*x*",
      "👨‍👩‍👧‍👦**",
    ])
    return start + pad + end
  }

  const makeRichAnswer = (idx) => {
    let markdown
    if (idx % 7 === 0) {
      markdown = makeOpenTailAnswer()
    } else {
      const eol = pick(["\n", "\n", "\n", "\r\n", "\r"])
      const blockCount = 1 + Math.floor(rand() * 5)
      const blocks = times(blockCount, blockCount, richBlock)
      if (rand() < 0.15) {
        // Unclosed tail fence
        blocks.push(`${pick(["```js", "~~~ts", "```chart", "```context"])}\n${richLine()}`)
      }
      markdown = blocks
        .map((b) => (eol === "\n" ? b : b.replace(/\n/g, eol)))
        .join(rand() < 0.65 ? eol + eol : eol)
      if (rand() < 0.25) markdown += eol
      if (rand() < 0.15) {
        // Truncate mid-scalar
        const pts = Array.from(markdown)
        markdown = pts.slice(0, 1 + Math.floor(rand() * Math.max(1, pts.length))).join("")
      }
    }
    return markdown
  }

  const makeEdit = (markdown) => {
    const pts = Array.from(markdown)
    const kind = Math.floor(rand() * 5)
    if (kind === 0) return `# Updated ${word()}\n\n${markdown}`
    if (kind === 1) {
      const mid = Math.floor(pts.length / 2)
      return pts.slice(0, mid).join("") + `\n\nInserted **${word()}**\n\n` + pts.slice(mid).join("")
    }
    if (kind === 2) return pts.slice(0, Math.floor(pts.length * 0.55)).join("")
    if (kind === 3) return `${markdown}\n\n- Extra ${word()} 🚀`
    const s = Math.floor(pts.length * 0.2)
    const e = Math.min(pts.length, s + Math.max(1, Math.floor(pts.length * 0.3)))
    return pts.slice(0, s).join("") + ` edited ${word()} ` + pts.slice(e).join("")
  }

  const answers = []
  let pIdx = 0
  let dIdx = 0
  for (let i = 0; i < count; i++) {
    let markdown
    let edit = null
    const bucket = i % 20
    if (bucket < 5 && pIdx < parityBatch.length) {
      markdown = parityBatch[pIdx++].markdown
      edit = rand() < 0.6 ? makeEdit(markdown) : null
    } else if (bucket < 11 && dIdx < docBatch.length) {
      const entry = docBatch[dIdx++]
      markdown = entry.markdown
      edit = entry.edit
    } else {
      markdown = makeRichAnswer(i)
      edit = rand() < 0.65 ? makeEdit(markdown) : null
    }

    const reopenEdit = rand() < 0.2 ? makeEdit(edit ?? markdown) : null
    const plans = makeCutPlans(markdown, cutsPerAnswer, rand)

    answers.push({
      id: i,
      markdown,
      edit,
      reopenEdit,
      plans,
    })
  }
  return answers
}

function isCombiningOrJoiner(cp) {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    cp === 0x200d ||
    cp === 0x094d ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff) ||
    (cp >= 0x1160 && cp <= 0x11ff)
  )
}

function isRegionalIndicator(cp) {
  return cp >= 0x1f1e6 && cp <= 0x1f1ff
}

function normalizeCuts(cutSet, totalScalars) {
  if (totalScalars === 0) return [0]
  const out = [...cutSet].filter((c) => Number.isInteger(c) && c > 0 && c < totalScalars)
  out.push(totalScalars)
  return [...new Set(out)].sort((a, b) => a - b)
}

/**
 * Generates `k` surrogate-safe Unicode scalar cut plans per answer, deliberately hitting:
 *  - 1-scalar cuts (full for short/medium answers, open-tail + boundaries for long answers),
 *  - CR/LF splits (cutting strictly between `\r` and `\n`),
 *  - Grapheme-cluster splits (between base + combining mark, ZWJ emoji, regional flags),
 *  - Surrogate-pair-safe boundaries (right after 2-UTF-16-unit scalars without splitting them),
 *  - Open-tail / syntax opener boundaries.
 */
export function makeCutPlans(markdown, k = 3, rand = mulberry32(1)) {
  const scalars = Array.from(markdown)
  const n = scalars.length
  if (n === 0) {
    return Array.from({ length: k }, (_, i) => ({ name: `empty-${i}`, cuts: [0] }))
  }

  // Find interesting scalar boundaries (CRLF, grapheme clusters, surrogate-pair boundaries, syntax openers)
  const crlfCuts = []
  const graphemeCuts = []
  const surrogateBoundaryCuts = []
  const openerCuts = []
  for (let i = 0; i < n; i++) {
    const ch = scalars[i]
    const cp = ch.codePointAt(0)
    if (ch === "\r" && i + 1 < n && scalars[i + 1] === "\n") {
      crlfCuts.push(i + 1) // strictly between \r and \n
    }
    if (i > 0 && isCombiningOrJoiner(cp)) {
      graphemeCuts.push(i) // strictly inside grapheme cluster
    }
    if (i > 0 && isRegionalIndicator(cp) && isRegionalIndicator(scalars[i - 1].codePointAt(0))) {
      graphemeCuts.push(i) // strictly between flag regional indicators
    }
    if (cp > 0xffff) {
      surrogateBoundaryCuts.push(i, i + 1) // around 2-unit UTF-16 scalar, NEVER inside it
    }
    if ("*`[()|>\\$~#-".includes(ch)) {
      openerCuts.push(i + 1)
    }
  }

  const plans = []

  // Plan 0: 1-unit cuts (every scalar if n <= 160, otherwise prefix coarse + 1-scalar open tail + CRLF/grapheme)
  if (k >= 1) {
    const set = new Set()
    if (n <= 160) {
      for (let i = 1; i <= n; i++) set.add(i)
    } else {
      const tailStart = Math.max(1, n - 72)
      let at = 0
      while (at < tailStart) {
        at = Math.min(tailStart, at + 16 + Math.floor(rand() * 32))
        set.add(at)
      }
      for (const c of crlfCuts.slice(0, 6)) set.add(c)
      for (const c of graphemeCuts.slice(0, 6)) set.add(c)
      for (let i = tailStart; i <= n; i++) set.add(i)
    }
    plans.push({ name: "one-unit", cuts: normalizeCuts(set, n) })
  }

  // Plan 1: Small random cuts + forced CRLF & grapheme-cluster splits
  if (k >= 2) {
    const set = new Set()
    for (const c of crlfCuts) set.add(c)
    for (const c of graphemeCuts) set.add(c)
    for (const c of surrogateBoundaryCuts.slice(0, 8)) set.add(c)
    let at = 0
    while (at < n) {
      at = Math.min(n, at + 1 + Math.floor(rand() * 8))
      set.add(at)
    }
    plans.push({ name: "small-grapheme-crlf", cuts: normalizeCuts(set, n) })
  }

  // Plan 2: Open-tail & syntax-boundary cuts
  if (k >= 3) {
    const set = new Set()
    const pickCount = Math.min(openerCuts.length, 4 + Math.floor(rand() * 8))
    for (let j = 0; j < pickCount; j++) {
      set.add(openerCuts[Math.floor(rand() * openerCuts.length)])
    }
    if (crlfCuts.length > 0) set.add(crlfCuts[Math.floor(rand() * crlfCuts.length)])
    if (graphemeCuts.length > 0) set.add(graphemeCuts[Math.floor(rand() * graphemeCuts.length)])
    const randomExtra = 2 + Math.floor(rand() * 6)
    for (let j = 0; j < randomExtra; j++) {
      set.add(1 + Math.floor(rand() * Math.max(1, n - 1)))
    }
    plans.push({ name: "open-tail-boundary", cuts: normalizeCuts(set, n) })
  }

  // Additional plans if k > 3
  const maxSteps = [2, 5, 13, 32]
  for (let p = 3; p < k; p++) {
    const maxStep = maxSteps[(p - 3) % maxSteps.length]
    const set = new Set()
    let at = 0
    while (at < n) {
      at = Math.min(n, at + 1 + Math.floor(rand() * maxStep))
      set.add(at)
    }
    plans.push({ name: `random-${p}`, cuts: normalizeCuts(set, n) })
  }

  return plans
}

export function slicePieces(markdown, cuts) {
  const scalars = Array.from(markdown)
  const pieces = []
  let prev = 0
  for (const cut of cuts) {
    pieces.push(scalars.slice(prev, cut).join(""))
    prev = cut
  }
  return pieces
}

function sanitizeCrashStderr(stderr) {
  const raw = (stderr || "").trim()
  if (!raw) return ""
  const beforeDump = raw.split(/\r?\nStack dump:/)[0].trim()
  const firstLines = beforeDump.split(/\r?\n/).slice(0, 3).join("\n")
  return firstLines.replace(/(?:\/[A-Za-z0-9._ -]+)+(?=\/[A-Za-z0-9._-]+\.swift)/g, "<path>").slice(0, 300)
}

function formatErrorMessage(err) {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Evaluates one answer in TypeScript across whole modes and streaming cut plans.
 * Optionally restricts evaluation to a single mode during shrinking.
 */
export function evaluateAnswerTS(api, answer, { modeFilter = null, selfCheck = true } = {}) {
  const { id, markdown, edit, reopenEdit, plans } = answer
  const scalars = Array.from(markdown)
  const selfDiffs = []

  const whole = {}
  const wantWhole = (key) => !modeFilter || modeFilter === key

  let docSnap = null
  if (
    wantWhole("whole-document") ||
    wantWhole("write-markdown") ||
    wantWhole("reuse-blocks")
  ) {
    try {
      docSnap = api.parseAnswerDocument(markdown)
      if (wantWhole("whole-document")) {
        whole.doc = stripSnapshot(docSnap)
      }
    } catch (err) {
      selfDiffs.push({
        id,
        mode: wantWhole("whole-document")
          ? "whole-document"
          : wantWhole("write-markdown")
            ? "write-markdown"
            : "reuse-blocks",
        planIndex: null,
        options: {},
        step: "parseAnswerDocument:ts-throw",
        tsOutput: { error: formatErrorMessage(err) },
        swiftOutput: null,
      })
    }
  }

  if (wantWhole("whole-markdown")) {
    const mdVariants = [
      ["mdDefault", { streaming: false, extendedMarkdown: false, legacyFences: false }],
      ["mdStream", { streaming: true, extendedMarkdown: false, legacyFences: false }],
      ["mdExt", { streaming: false, extendedMarkdown: true, legacyFences: false }],
      ["mdExtStream", { streaming: true, extendedMarkdown: true, legacyFences: false }],
      ["mdLegacy", { streaming: false, extendedMarkdown: false, legacyFences: true }],
    ]
    for (const [key, variantOpts] of mdVariants) {
      try {
        whole[key] = plain(api.parseAnswerMarkdown(markdown, variantOpts))
      } catch (err) {
        selfDiffs.push({
          id,
          mode: "whole-markdown",
          planIndex: null,
          options: variantOpts,
          step: `${key}:ts-throw`,
          tsOutput: { error: formatErrorMessage(err) },
          swiftOutput: null,
        })
      }
    }
  }

  if (wantWhole("write-markdown") && docSnap !== null) {
    try {
      whole.writtenNodes = api.writeAnswerMarkdown(docSnap.nodes)
      whole.writtenBlocks = api.writeAnswerMarkdown(api.answerSnapshotBlocks(docSnap))
    } catch (err) {
      selfDiffs.push({
        id,
        mode: "write-markdown",
        planIndex: null,
        options: {},
        step: "writeAnswerMarkdown:ts-throw",
        tsOutput: { error: formatErrorMessage(err) },
        swiftOutput: null,
      })
    }
  }

  if (wantWhole("reuse-blocks") && docSnap !== null && edit !== null && edit !== undefined) {
    try {
      const editedDoc = api.parseAnswerDocument(edit)
      const reusedSnap = api.reuseAnswerBlocks(docSnap, editedDoc)
      const reusedBlocks = api.reuseAnswerBlocks(
        api.answerSnapshotBlocks(docSnap),
        api.answerSnapshotBlocks(editedDoc),
      )
      whole.reuse = {
        snapshot: stripSnapshot(reusedSnap),
        blocks: plain(reusedBlocks),
      }
    } catch (err) {
      selfDiffs.push({
        id,
        mode: "reuse-blocks",
        planIndex: null,
        options: {},
        step: "reuseAnswerBlocks:ts-throw",
        tsOutput: { error: formatErrorMessage(err) },
        swiftOutput: null,
      })
    }
  }

  const streams = []
  if (!modeFilter || modeFilter === "stream-cuts") {
    for (let planIndex = 0; planIndex < plans.length; planIndex++) {
      const plan = plans[planIndex]
      let currentStep = "init"
      try {
        const docV1 = api.createAnswerDocument({ changeVersion: 1 })
        const docV2 = api.createAnswerDocument({ changeVersion: 2 })
        let recvV1 = api.emptyAnswerSnapshot
        let recvV2 = api.emptyAnswerSnapshot

        const snapshots = []
        const changesV1 = []
        const changesV2 = []

        const stepCheck = (stepName, c1, c2, expectedWholeText = null, finalWhole = false) => {
          const j1 = JSON.stringify(c1)
          const j2 = JSON.stringify(c2)
          changesV1.push(j1)
          changesV2.push(j2)
          const s1 = stripSnapshot(docV1.snapshot())
          if (selfCheck) {
            const s2 = stripSnapshot(docV2.snapshot())
            recvV1 = api.applyAnswerChange(recvV1, JSON.parse(j1))
            recvV2 = api.applyAnswerChange(recvV2, JSON.parse(j2))
            const r1 = stripSnapshot(recvV1)
            const r2 = stripSnapshot(recvV2)
            if (!exactEqual(s1, s2)) {
              selfDiffs.push({
                id,
                mode: "stream-cuts",
                planIndex,
                options: { changeVersion: 2 },
                step: `${stepName}:ts-v1-vs-v2`,
                tsOutput: s1,
                swiftOutput: s2,
              })
            } else if (!exactEqual(r1, s1)) {
              selfDiffs.push({
                id,
                mode: "stream-cuts",
                planIndex,
                options: { changeVersion: 1 },
                step: `${stepName}:ts-v1-self-replay`,
                tsOutput: s1,
                swiftOutput: r1,
              })
            } else if (!exactEqual(r2, s2)) {
              selfDiffs.push({
                id,
                mode: "stream-cuts",
                planIndex,
                options: { changeVersion: 2 },
                step: `${stepName}:ts-v2-self-replay`,
                tsOutput: s2,
                swiftOutput: r2,
              })
            } else if (expectedWholeText !== null) {
              let wholeSnap
              if (finalWhole) {
                wholeSnap = stripSnapshot(api.parseAnswerDocument(expectedWholeText))
              } else {
                const tmp = api.createAnswerDocument()
                tmp.append(expectedWholeText)
                wholeSnap = stripSnapshot(tmp.snapshot())
              }
              if (!exactEqual(s1, wholeSnap)) {
                selfDiffs.push({
                  id,
                  mode: "stream-cuts",
                  planIndex,
                  options: { changeVersion: 1 },
                  step: `${stepName}:ts-incremental-vs-whole`,
                  tsOutput: s1,
                  swiftOutput: wholeSnap,
                  tsWholeDoc: wholeSnap,
                })
              }
            }
          }
          return s1
        }

        let prev = 0
        for (let c = 0; c < plan.cuts.length; c++) {
          currentStep = `append[${c}]`
          const cut = plan.cuts[c]
          const delta = scalars.slice(prev, cut).join("")
          const prefix = scalars.slice(0, cut).join("")
          prev = cut
          const c1 = docV1.append(delta)
          const c2 = docV2.append(delta)
          snapshots.push(stepCheck(currentStep, c1, c2, prefix, false))
        }

        let edited = null
        if (edit !== null && edit !== undefined) {
          currentStep = "sync"
          const c1 = docV1.sync(edit)
          const c2 = docV2.sync(edit)
          edited = stepCheck("sync", c1, c2)
        }

        currentStep = "finish"
        const fin1 = docV1.finish()
        const fin2 = docV2.finish()
        const finished = stepCheck("finish", fin1, fin2, edit === null ? markdown : null, true)

        let reopened = null
        let reopenedFinal = null
        if (reopenEdit !== null && reopenEdit !== undefined) {
          currentStep = "reopen"
          const rc1 = docV1.sync(reopenEdit)
          const rc2 = docV2.sync(reopenEdit)
          reopened = stepCheck("reopen", rc1, rc2)
          currentStep = "reopenFinish"
          const rf1 = docV1.finish()
          const rf2 = docV2.finish()
          reopenedFinal = stepCheck("reopenFinish", rf1, rf2)
        }

        streams.push({
          cuts: plan.cuts,
          snapshots,
          edited,
          finished,
          reopened,
          reopenedFinal,
          changesV1,
          changesV2,
        })
      } catch (err) {
        selfDiffs.push({
          id,
          mode: "stream-cuts",
          planIndex,
          options: {},
          step: `${currentStep}:ts-throw`,
          tsOutput: { error: formatErrorMessage(err) },
          swiftOutput: null,
        })
      }
    }
  }

  return {
    corpusCase: {
      id,
      markdown,
      edit: edit ?? null,
      reopenEdit: reopenEdit ?? null,
      whole: Object.keys(whole).length > 0 ? whole : undefined,
      streams: streams.length > 0 ? streams : undefined,
    },
    selfDiffs,
  }
}

/**
 * Replays Swift-emitted v1 & v2 change JSON strings through TypeScript's `applyAnswerChange`.
 */
function replaySwiftChangesInTS(api, evaluatedCases, swiftChangesPath) {
  const diffs = []
  let replayedV1 = 0
  let replayedV2 = 0
  if (!existsSync(swiftChangesPath)) return { diffs, replayedV1, replayedV2 }

  const byId = new Map(evaluatedCases.map((c) => [c.id, c]))
  const raw = readFileSync(swiftChangesPath, "utf8")
  if (!raw.trim()) return { diffs, replayedV1, replayedV2 }

  for (const line of raw.split("\n")) {
    if (!line.trim()) continue
    const rec = JSON.parse(line)
    const entry = byId.get(rec.id)
    if (!entry || !entry.streams || !entry.streams[rec.planIndex]) continue
    const stream = entry.streams[rec.planIndex]

    // Expected snapshot sequence matching changesV1 / changesV2 order
    const expectedSteps = []
    for (let i = 0; i < stream.snapshots.length; i++) {
      expectedSteps.push({ name: `append[${i}]`, snap: stream.snapshots[i] })
    }
    if (stream.edited !== null) expectedSteps.push({ name: "sync", snap: stream.edited })
    if (stream.finished !== null) expectedSteps.push({ name: "finish", snap: stream.finished })
    if (stream.reopened !== null) expectedSteps.push({ name: "reopen", snap: stream.reopened })
    if (stream.reopenedFinal !== null) expectedSteps.push({ name: "reopenFinish", snap: stream.reopenedFinal })

    for (const [version, list] of [
      [1, rec.changesV1 || []],
      [2, rec.changesV2 || []],
    ]) {
      let recv = api.emptyAnswerSnapshot
      for (let stepIdx = 0; stepIdx < list.length && stepIdx < expectedSteps.length; stepIdx++) {
        const expected = expectedSteps[stepIdx]
        try {
          recv = api.applyAnswerChange(recv, JSON.parse(list[stepIdx]))
          if (version === 1) replayedV1++
          else replayedV2++
          const actual = stripSnapshot(recv)
          if (!exactEqual(actual, expected.snap)) {
            diffs.push({
              id: rec.id,
              mode: "stream-cuts",
              planIndex: rec.planIndex,
              options: { changeVersion: version },
              step: `${expected.name}:swift-v${version}-to-ts`,
              tsOutput: expected.snap,
              swiftOutput: actual,
            })
            break
          }
        } catch (err) {
          diffs.push({
            id: rec.id,
            mode: "stream-cuts",
            planIndex: rec.planIndex,
            options: { changeVersion: version },
            step: `${expected.name}:swift-v${version}-to-ts-error`,
            tsOutput: expected.snap,
            swiftOutput: { error: err?.message ?? String(err), change: list[stepIdx] },
          })
          break
        }
      }
    }
  }
  return { diffs, replayedV1, replayedV2 }
}

/**
 * Probes whether standard `swift test` can launch binaries in this environment.
 */
function probeSwiftTest(workTmp) {
  const version = spawnSync("swift", ["--version"], { cwd: ROOT, encoding: "utf8" })
  if (version.error || version.status !== 0) {
    return { ok: false, blocked: false, reason: "swift toolchain is not installed" }
  }
  const probeDir = mkdtempSync(join(workTmp, "oam-swift-probe-"))
  try {
    writeFileSync(
      join(probeDir, "Package.swift"),
      '// swift-tools-version: 5.9\nimport PackageDescription\nlet package = Package(name: "Probe")\n',
    )
    const probe = spawnSync("swift", ["package", "dump-package", "--package-path", probeDir], {
      cwd: probeDir,
      env: { ...process.env, TMPDIR: probeDir },
      encoding: "utf8",
    })
    if (probe.status !== 0) {
      const combined = `${probe.stderr || ""}\n${probe.stdout || ""}`
      const blocked =
        probe.signal === "SIGKILL" ||
        probe.status === 137 ||
        /Missing or empty JSON output from manifest compilation|Killed: 9|cannot execute|Operation not permitted/i.test(
          combined,
        )
      if (blocked) {
        return { ok: false, blocked: true, reason: "built Swift executables blocked by environment policy" }
      }
      return { ok: false, blocked: false, reason: combined.trim() || "swift package probe failed" }
    }
    return { ok: true, blocked: false }
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
}

const GENERIC_XCTEST_SHIM = `
import Foundation
public struct XCTSkip: Error { public let message: String?; public init(_ m: String? = nil) { message = m } }
public struct XCTUnwrapFailure: Error {}
public final class ParityFailLog: @unchecked Sendable {
  public static let shared = ParityFailLog()
  public var failures: [String] = []
}
open class XCTestCase: NSObject { public required override init() { super.init() } }
public func XCTFail(_ m: String = "", file: StaticString = #filePath, line: UInt = #line) {
  ParityFailLog.shared.failures.append("\\(line): \\(m)")
}
public func XCTAssertTrue(_ e: @autoclosure () throws -> Bool, _ m: @autoclosure () -> String = "", file: StaticString = #filePath, line: UInt = #line) {
  do { if !(try e()) { XCTFail(m(), file: file, line: line) } } catch { XCTFail("\\(error) \\(m())", file: file, line: line) }
}
public func XCTUnwrap<T>(_ e: @autoclosure () throws -> T?, _ m: @autoclosure () -> String = "", file: StaticString = #filePath, line: UInt = #line) throws -> T {
  if let v = try e() { return v }; XCTFail("nil: \\(m())", file: file, line: line); throw XCTUnwrapFailure()
}
`

/**
 * Reusable Swift runner supporting:
 *  1) SWIFT_LOCAL_RUNNER (with build caching via SWIFT_LOCAL_OUT)
 *  2) Standard `swift test` (with `--skip-build` on subsequent calls)
 *  3) Generic self-contained dylib + `swift` interpreter fallback when OS policy blocks compiled binaries
 */
class SwiftParityRunner {
  constructor(workTmp) {
    this.workTmp = workTmp
    this.buildDir = join(workTmp, "swift-build")
    mkdirSync(this.buildDir, { recursive: true })
    this.built = false
    this.mode = null
  }

  detectMode() {
    if (this.mode) return this.mode
    if (process.env.SWIFT_LOCAL_RUNNER) {
      this.mode = "local-runner"
      return this.mode
    }
    const probe = probeSwiftTest(this.workTmp)
    if (probe.ok) {
      this.mode = "swift-test"
      return this.mode
    }
    if (probe.blocked) {
      this.mode = "dylib-fallback"
      return this.mode
    }
    throw new Error(`Swift parity runner unavailable: ${probe.reason}`)
  }

  ensureBuiltDylibFallback() {
    if (this.built) return
    const sourcesDir = join(ROOT, "Sources", "AnswerMarkdown")
    const srcFiles = readdirSync(sourcesDir)
      .filter((f) => f.endsWith(".swift"))
      .sort()
      .map((f) => join(sourcesDir, f))

    const shimPath = join(this.buildDir, "XCTestShim.swift")
    writeFileSync(shimPath, GENERIC_XCTEST_SHIM)

    const runStep = (cmd, args) => {
      const res = spawnSync(cmd, args, {
        cwd: ROOT,
        env: { ...process.env, TMPDIR: this.workTmp },
        encoding: "utf8",
      })
      if (res.status !== 0) {
        throw new Error(`${cmd} ${args.join(" ")} failed:\n${res.stderr}\n${res.stdout}`)
      }
    }

    runStep("swiftc", [
      "-swift-version",
      "6",
      "-emit-library",
      "-emit-module",
      "-module-name",
      "XCTest",
      shimPath,
      "-o",
      join(this.buildDir, "libXCTest.dylib"),
      "-emit-module-path",
      join(this.buildDir, "XCTest.swiftmodule"),
    ])

    runStep("swiftc", [
      "-swift-version",
      "6",
      "-O",
      "-enable-testing",
      "-emit-library",
      "-emit-module",
      "-module-name",
      "AnswerMarkdown",
      ...srcFiles,
      "-o",
      join(this.buildDir, "libAnswerMarkdown.dylib"),
      "-emit-module-path",
      join(this.buildDir, "AnswerMarkdown.swiftmodule"),
    ])

    const resAccessor = join(this.buildDir, "ResourceAccessor.swift")
    const testsDir = join(ROOT, "Tests", "AnswerMarkdownTests")
    writeFileSync(
      resAccessor,
      `import Foundation\nextension Foundation.Bundle { static let module = Bundle(path: ${JSON.stringify(testsDir)})! }\n`,
    )

    runStep("swiftc", [
      "-swift-version",
      "6",
      "-enable-testing",
      "-emit-library",
      "-emit-module",
      "-module-name",
      "ParityHarness",
      "-I",
      this.buildDir,
      "-L",
      this.buildDir,
      "-lAnswerMarkdown",
      "-lXCTest",
      join(testsDir, "ParitySamplesTests.swift"),
      resAccessor,
      "-o",
      join(this.buildDir, "libParityHarness.dylib"),
      "-emit-module-path",
      join(this.buildDir, "ParityHarness.swiftmodule"),
    ])

    const runnerSwift = join(this.buildDir, "run-parity.swift")
    writeFileSync(
      runnerSwift,
      `import Foundation\nimport XCTest\n@testable import ParityHarness\nsetvbuf(stdout, nil, _IOLBF, 0)\ndo {\n  try ParitySamplesTests().testParityCorpus()\n  if !ParityFailLog.shared.failures.isEmpty {\n    for f in ParityFailLog.shared.failures { print("FAIL:", f) }\n    exit(1)\n  }\n  exit(0)\n} catch {\n  print("ERROR:", error)\n  exit(2)\n}\n`,
    )
    this.built = true
  }

  extractTsOutputForProgress(corpus, progress) {
    if (!Array.isArray(corpus) || typeof progress?.id !== "number") return null
    const entry = corpus.find((c) => c.id === progress.id)
    if (!entry) return null
    const mode = progress.mode
    if (mode === "whole-document") return entry.whole?.doc ?? null
    if (mode === "whole-markdown") return entry.whole?.[progress.step] ?? null
    if (mode === "write-markdown") {
      return entry.whole
        ? { nodes: entry.whole.writtenNodes ?? null, blocks: entry.whole.writtenBlocks ?? null }
        : null
    }
    if (mode === "reuse-blocks") return entry.whole?.reuse ?? null
    if (mode === "stream-cuts") {
      const stream = entry.streams?.[progress.planIndex ?? 0]
      if (!stream) return null
      const m = /^append\[(\d+)\]$/.exec(progress.step || "")
      if (m) return stream.snapshots?.[Number(m[1])] ?? null
      if (progress.step === "sync") return stream.edited ?? null
      if (progress.step === "finish") return stream.finished ?? null
      if (progress.step === "reopen") return stream.reopened ?? null
      if (progress.step === "reopenFinish") return stream.reopenedFinal ?? null
      return stream.finished ?? null
    }
    return null
  }

  runCorpus({ corpusPath, corpus = null, outPath, swiftChangesPath = null, recordOnly = true, quiet = false }) {
    const mode = this.detectMode()
    const progressPath = join(this.workTmp, "swift-progress.json")
    if (existsSync(progressPath)) rmSync(progressPath, { force: true })
    const env = {
      ...process.env,
      TMPDIR: this.workTmp,
      ANSWER_PARITY_CORPUS: corpusPath,
      ANSWER_PARITY_OUT: outPath,
      ANSWER_PARITY_PROGRESS: progressPath,
      ANSWER_PARITY_RECORD_ONLY: recordOnly ? "1" : "0",
    }
    if (swiftChangesPath) {
      env.ANSWER_PARITY_SWIFT_CHANGES = swiftChangesPath
    } else {
      delete env.ANSWER_PARITY_SWIFT_CHANGES
    }

    let res
    if (mode === "local-runner") {
      const cachedRun = join(this.buildDir, "run.swift")
      const cachedLib = join(this.buildDir, "libAnswerMarkdownLocalTests.dylib")
      if (this.built && existsSync(cachedRun) && existsSync(cachedLib)) {
        res = spawnSync(
          "swift",
          ["-I", this.buildDir, "-L", this.buildDir, "-lXCTest", cachedRun, "ParitySamplesTests.testParityCorpus"],
          {
            cwd: ROOT,
            env: { ...env, DYLD_LIBRARY_PATH: this.buildDir },
            encoding: "utf8",
          },
        )
      } else {
        res = spawnSync(
          process.env.SWIFT_LOCAL_RUNNER,
          [ROOT, "AnswerMarkdown", "Tests/AnswerMarkdownTests", "ParitySamplesTests.testParityCorpus"],
          {
            cwd: ROOT,
            env: { ...env, OPT: process.env.OPT || "-O", SWIFT_LOCAL_OUT: this.buildDir },
            encoding: "utf8",
          },
        )
        if (existsSync(cachedRun) && existsSync(cachedLib)) this.built = true
      }
    } else if (mode === "swift-test") {
      const args = ["test"]
      if (this.built) args.push("--skip-build")
      args.push("--filter", "ParitySamplesTests/testParityCorpus")
      res = spawnSync("swift", args, { cwd: ROOT, env, encoding: "utf8" })
      if (res.status === 0 || existsSync(outPath) || existsSync(progressPath)) this.built = true
    } else {
      this.ensureBuiltDylibFallback()
      res = spawnSync(
        "swift",
        [
          "-I",
          this.buildDir,
          "-L",
          this.buildDir,
          "-lAnswerMarkdown",
          "-lXCTest",
          "-lParityHarness",
          join(this.buildDir, "run-parity.swift"),
        ],
        {
          cwd: ROOT,
          env: { ...env, DYLD_LIBRARY_PATH: this.buildDir },
          encoding: "utf8",
        },
      )
    }

    if (!quiet && res.stdout) process.stdout.write(res.stdout)
    if (!existsSync(outPath)) {
      let progress = null
      if (existsSync(progressPath)) {
        try {
          const raw = readFileSync(progressPath, "utf8").trim()
          if (raw) progress = JSON.parse(raw)
        } catch {
          progress = null
        }
      }
      if (progress && typeof progress.id === "number") {
        const crashMode =
          typeof progress.mode === "string" && progress.mode.length > 0 ? progress.mode : "whole-document"
        const crashStep =
          typeof progress.step === "string" && progress.step.length > 0 ? progress.step : "crash"
        const planIndex = typeof progress.planIndex === "number" ? progress.planIndex : null
        const exitDesc = res.signal ?? res.status ?? "unknown"
        if (!quiet) {
          console.error(
            `Swift parity runner (${mode}) crashed (${exitDesc}) on answer id=${progress.id} (${crashMode} @ ${crashStep})`,
          )
        }
        this.lastTotalDiffs = 1
        return [
          {
            id: progress.id,
            mode: crashMode,
            planIndex,
            options: progress.options && typeof progress.options === "object" ? progress.options : {},
            step: `${crashStep}:swift-crash`,
            tsOutput: this.extractTsOutputForProgress(corpus, progress),
            swiftOutput: {
              crash: true,
              status: res.status ?? null,
              signal: res.signal ?? null,
              stderr: sanitizeCrashStderr(res.stderr),
            },
          },
        ]
      }
      throw new Error(
        `Swift parity runner (${mode}) exited ${res.status ?? res.signal} without writing ${outPath}:\n${res.stderr || ""}\n${res.stdout || ""}`,
      )
    }
    const parsedDiffs = JSON.parse(readFileSync(outPath, "utf8"))
    const totalMatch = /swift parity corpus:[^\n]*\bdiffs=(\d+)/.exec(res.stdout || "")
    this.lastTotalDiffs = totalMatch ? Math.max(Number(totalMatch[1]), parsedDiffs.length) : parsedDiffs.length
    return parsedDiffs
  }
}

function stableJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`
  const keys = Object.keys(value).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(",")}}`
}

function normalizeStepCategory(step) {
  const raw = typeof step === "string" && step.length > 0 ? step : "unknown"
  return raw.replace(/^append\[\d+\]/, "append")
}

function extractStringEditKinds(a, b) {
  const kinds = new Set()
  let i = 0
  let j = 0
  const maxKinds = 8
  const window = 32
  while ((i < a.length || j < b.length) && kinds.size < maxKinds) {
    while (i < a.length && j < b.length && a.charCodeAt(i) === b.charCodeAt(j)) {
      i++
      j++
    }
    if (i >= a.length && j >= b.length) break

    let best = null
    const maxDi = Math.min(window, a.length - i)
    const maxDj = Math.min(window, b.length - j)
    for (let sum = 1; sum <= maxDi + maxDj && !best; sum++) {
      const startDi = Math.max(0, sum - maxDj)
      const endDi = Math.min(maxDi, sum)
      for (let di = startDi; di <= endDi; di++) {
        const dj = sum - di
        const ai = i + di
        const bj = j + dj
        const remA = a.length - ai
        const remB = b.length - bj
        if (remA === 0 && remB === 0) {
          best = { di, dj }
          break
        }
        const syncLen = Math.min(4, remA, remB)
        if (syncLen > 0 && a.slice(ai, ai + syncLen) === b.slice(bj, bj + syncLen)) {
          best = { di, dj }
          break
        }
      }
    }

    if (best) {
      const ins = a.slice(i, i + best.di)
      const del = b.slice(j, j + best.dj)
      if (del.length === 0) {
        kinds.add(`ins:${ins.slice(0, 16)}`)
      } else if (ins.length === 0) {
        kinds.add(`del:${del.slice(0, 16)}`)
      } else {
        kinds.add(`rep:${ins.slice(0, 16)}=>${del.slice(0, 16)}`)
      }
      i += best.di
      j += best.dj
    } else {
      kinds.add(`diff:${a.slice(i, i + 12)}=>${b.slice(j, j + 12)}`)
      break
    }
  }
  return [...kinds].sort()
}

function describeRunMarks(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || typeof obj.text !== "string") return ""
  const flags = []
  if (obj.bold) flags.push("bold")
  if (obj.italic) flags.push("italic")
  if (obj.code) flags.push("code")
  if (obj.link) flags.push("link")
  if (typeof obj.href === "string") flags.push("href")
  if (typeof obj.ref === "string") flags.push("ref")
  return flags.length > 0 ? `(${flags.join("+")})` : "(plain)"
}

function collectStructuralMismatches(tsVal, swiftVal, path = "$", out = new Set(), kinds = new Set()) {
  if (out.size >= 12) return
  if (exactEqual(tsVal, swiftVal)) return
  if (
    tsVal === null ||
    swiftVal === null ||
    typeof tsVal !== typeof swiftVal ||
    Array.isArray(tsVal) !== Array.isArray(swiftVal)
  ) {
    const tType = tsVal === null ? "null" : Array.isArray(tsVal) ? "array" : typeof tsVal
    const sType = swiftVal === null ? "null" : Array.isArray(swiftVal) ? "array" : typeof swiftVal
    const kind = `type:${path}:${tType}-vs-${sType}`
    kinds.add(kind)
    out.add(kind)
    return
  }

  if (typeof tsVal === "string") {
    const editKinds = extractStringEditKinds(tsVal, swiftVal)
    kinds.add(`str:${path}`)
    if (editKinds.length === 0) {
      out.add(`str:${path}`)
    } else {
      for (const ek of editKinds) {
        out.add(`str:${path}:${ek}`)
        if (out.size >= 12) break
      }
    }
    return
  }

  if (typeof tsVal !== "object") {
    const kind = `val:${path}:${String(tsVal)}-vs-${String(swiftVal)}`
    kinds.add(`val:${path}`)
    out.add(kind)
    return
  }

  if (Array.isArray(tsVal)) {
    if (tsVal.length !== swiftVal.length) {
      const kind = `len:${path}:${tsVal.length > swiftVal.length ? "gt" : "lt"}`
      kinds.add(kind)
      out.add(kind)
    }
    const len = Math.min(tsVal.length, swiftVal.length)
    for (let i = 0; i < len && out.size < 12; i++) {
      const a = tsVal[i]
      const b = swiftVal[i]
      if (exactEqual(a, b)) continue
      let elemTag = "[]"
      if (a && b && typeof a === "object" && !Array.isArray(a) && typeof b === "object" && !Array.isArray(b)) {
        if (typeof a.type === "string" || typeof b.type === "string") {
          elemTag = a.type === b.type ? `[${a.type}]` : `[${a.type ?? "?"}=>${b.type ?? "?"}]`
        } else if (typeof a.text === "string" && typeof b.text === "string") {
          const ma = describeRunMarks(a)
          const mb = describeRunMarks(b)
          elemTag = ma === mb ? `[${ma}]` : `[${ma}=>${mb}]`
        }
      }
      collectStructuralMismatches(a, b, `${path}${elemTag}`, out, kinds)
    }
    return
  }

  if ("crash" in swiftVal || "crash" in tsVal) {
    const kind = `crash:${path}:${swiftVal.signal ?? swiftVal.status ?? tsVal.signal ?? tsVal.status ?? "unknown"}`
    kinds.add("crash")
    out.add(kind)
    return
  }
  if ("error" in swiftVal || "error" in tsVal) {
    const msg = String(swiftVal.error ?? tsVal.error ?? "").slice(0, 40)
    const kind = `error:${path}:${msg}`
    kinds.add("error")
    out.add(kind)
    return
  }

  const tsKeys = Object.keys(tsVal).sort()
  const swiftKeys = Object.keys(swiftVal).sort()
  const keySet = new Set([...tsKeys, ...swiftKeys])
  for (const k of [...keySet].sort()) {
    if (out.size >= 12) break
    const hasT = Object.hasOwn(tsVal, k)
    const hasS = Object.hasOwn(swiftVal, k)
    if (!hasT || !hasS) {
      const kind = `key:${path}.${k}:${hasT ? "ts-only" : "swift-only"}`
      kinds.add(kind)
      out.add(kind)
      continue
    }
    if (k === "block" && tsVal[k] && swiftVal[k] && typeof tsVal[k] === "object" && typeof swiftVal[k] === "object") {
      const bt =
        tsVal[k].type === swiftVal[k].type ? tsVal[k].type : `${tsVal[k].type ?? "?"}=>${swiftVal[k].type ?? "?"}`
      collectStructuralMismatches(tsVal[k], swiftVal[k], `${path}.block(${bt})`, out, kinds)
    } else {
      collectStructuralMismatches(tsVal[k], swiftVal[k], `${path}.${k}`, out, kinds)
    }
  }
}

export function classifyDiff(diff) {
  const mode = diff.mode ?? "unknown"
  const optionsKey = stableJson(diff.options ?? {})
  const stepCategory = normalizeStepCategory(diff.step)
  const details = new Set()
  const kinds = new Set()
  collectStructuralMismatches(diff.tsOutput, diff.swiftOutput, "$", details, kinds)
  const sortedDetails = [...details].sort()
  const sortedKinds = [...kinds].sort()
  const mismatchSummary = sortedDetails.join("|") || "diff"
  const mismatchKind = sortedKinds.join("|") || "diff"
  return {
    mode,
    optionsKey,
    stepCategory,
    mismatchKind,
    mismatchSummary,
    kindSet: kinds,
    detailSet: details,
    signature: `${mode}|${optionsKey}|${stepCategory}|${mismatchSummary}`,
  }
}

function prepareAnswerForDiff(baseAnswer, diff) {
  const mode = diff.mode
  const planIdx = diff.planIndex ?? 0
  return {
    id: 0,
    markdown: baseAnswer.markdown,
    edit: mode === "reuse-blocks" || mode === "stream-cuts" ? baseAnswer.edit : null,
    reopenEdit: mode === "stream-cuts" ? baseAnswer.reopenEdit : null,
    plans:
      mode === "stream-cuts"
        ? [baseAnswer.plans[planIdx] ?? { name: "single", cuts: [Array.from(baseAnswer.markdown).length] }]
        : [],
  }
}

function answerComplexityScore(answer) {
  return (
    answer.markdown.length +
    (answer.edit ? answer.edit.length : 0) +
    (answer.reopenEdit ? answer.reopenEdit.length : 0) +
    (answer.plans[0]?.cuts.length ?? 0) * 0.01
  )
}

/**
 * Adjusts scalar cuts when `markdown` is reduced to a shorter string of `newLen` scalars.
 */
function rescaleCuts(oldCuts, oldLen, newLen) {
  if (newLen === 0) return [0]
  if (oldLen === 0) return [newLen]
  const set = new Set()
  for (const c of oldCuts) {
    const mapped = Math.round((c * newLen) / oldLen)
    if (mapped > 0 && mapped < newLen) set.add(mapped)
  }
  return normalizeCuts(set, newLen)
}

/**
 * Batched delta-debugger that shrinks a diverging case (markdown, cuts, edit, reopenEdit)
 * in a handful of Swift calls.
 */
function shrinkDivergence(api, swiftRunner, workTmp, baseAnswer, diff, shrinkOpts = {}) {
  const mode = diff.mode
  let current = prepareAnswerForDiff(baseAnswer, diff)
  let bestDiff = diff
  let targetCls = shrinkOpts.targetCls ?? classifyDiff(diff)
  const forbiddenSignatures = shrinkOpts.forbiddenSignatures ?? new Set()
  const isTsThrowOnly = typeof diff.step === "string" && diff.step.endsWith(":ts-throw")

  const checkCandidates = (candidates) => {
    if (candidates.length === 0) return null
    const corpus = []
    const indexed = candidates.map((cand, idx) => ({ ...cand, id: idx }))
    const selfDiffMap = new Map()
    for (const cand of indexed) {
      const { corpusCase, selfDiffs } = evaluateAnswerTS(api, cand, {
        modeFilter: mode,
        selfCheck: mode === "stream-cuts",
      })
      corpus.push(corpusCase)
      if (selfDiffs.length > 0) selfDiffMap.set(cand.id, selfDiffs[0])
    }

    const allDiffs = []
    if (!isTsThrowOnly) {
      const corpusPath = join(workTmp, "shrink-corpus.json")
      const outPath = join(workTmp, "shrink-out.json")
      const swiftChangesPath = mode === "stream-cuts" ? join(workTmp, "shrink-swift-changes.ndjson") : null
      writeFileSync(corpusPath, JSON.stringify(corpus))
      if (existsSync(outPath)) rmSync(outPath, { force: true })
      if (swiftChangesPath && existsSync(swiftChangesPath)) rmSync(swiftChangesPath, { force: true })

      const swiftDiffs = swiftRunner.runCorpus({
        corpusPath,
        corpus,
        outPath,
        swiftChangesPath,
        recordOnly: true,
        quiet: true,
      })

      allDiffs.push(...swiftDiffs)
      if (swiftChangesPath) {
        const replay = replaySwiftChangesInTS(api, corpus, swiftChangesPath)
        allDiffs.push(...replay.diffs)
      }
    }
    for (const [, sd] of selfDiffMap) allDiffs.push(sd)

    // Pick the shortest candidate that preserves the same fault signature/category
    // (preventing one fault from silently collapsing into a different fault during shrinking).
    let winner = null
    for (const d of allDiffs) {
      if (d.mode !== mode) continue
      const cand = indexed[d.id]
      if (!cand) continue
      const candCls = classifyDiff(d)
      if (candCls.optionsKey !== targetCls.optionsKey) continue
      if (candCls.stepCategory !== targetCls.stepCategory) continue
      const matchesExact = candCls.signature === targetCls.signature
      const matchesSubset =
        !forbiddenSignatures.has(candCls.signature) &&
        candCls.detailSet.size > 0 &&
        [...candCls.detailSet].every((tag) => targetCls.detailSet.has(tag)) &&
        [...candCls.kindSet].every((tag) => targetCls.kindSet.has(tag))
      if (!matchesExact && !matchesSubset) continue
      const score = answerComplexityScore(cand)
      if (!winner || score < winner.score) {
        winner = { cand, diff: d, cls: candCls, score }
      }
    }
    return winner
  }

  for (let round = 0; round < 8; round++) {
    const candidates = []
    const scalars = Array.from(current.markdown)
    const oldLen = scalars.length
    const baseCuts = current.plans[0]?.cuts ?? [oldLen]

    const makeCand = (md, cuts = null, edit = current.edit, reopenEdit = current.reopenEdit) => {
      const newLen = Array.from(md).length
      const nextCuts =
        mode === "stream-cuts" ? (cuts ?? rescaleCuts(baseCuts, oldLen, newLen)) : []
      return {
        id: 0,
        markdown: md,
        edit,
        reopenEdit,
        plans: mode === "stream-cuts" ? [{ name: "shrunk", cuts: nextCuts }] : [],
      }
    }

    // 1. Try dropping reopenEdit / edit first
    if (current.reopenEdit !== null) {
      candidates.push(makeCand(current.markdown, baseCuts, current.edit, null))
    }
    if (mode === "stream-cuts" && current.edit !== null) {
      candidates.push(makeCand(current.markdown, baseCuts, null, null))
    }

    // 2. Try block-level reductions (\n\n)
    const blocks = current.markdown.split("\n\n")
    if (blocks.length > 1) {
      const mid = Math.floor(blocks.length / 2)
      candidates.push(makeCand(blocks.slice(0, mid).join("\n\n")))
      candidates.push(makeCand(blocks.slice(mid).join("\n\n")))
      for (let b = 0; b < Math.min(blocks.length, 6); b++) {
        candidates.push(makeCand(blocks[b]))
      }
    }

    // 3. Try line-level reductions (\n)
    const lines = current.markdown.split("\n")
    if (lines.length > 1) {
      const mid = Math.floor(lines.length / 2)
      candidates.push(makeCand(lines.slice(0, mid).join("\n")))
      candidates.push(makeCand(lines.slice(mid).join("\n")))
      for (let l = 0; l < Math.min(lines.length, 6); l++) {
        const without = [...lines.slice(0, l), ...lines.slice(l + 1)].join("\n")
        if (without.length < current.markdown.length) candidates.push(makeCand(without))
      }
    }

    // 4. Scalar prefix / suffix / chunk removal
    if (oldLen > 2) {
      const mid = Math.floor(oldLen / 2)
      candidates.push(makeCand(scalars.slice(0, mid).join("")))
      candidates.push(makeCand(scalars.slice(mid).join("")))
      candidates.push(makeCand(scalars.slice(0, oldLen - 1).join("")))
      candidates.push(makeCand(scalars.slice(1).join("")))
      if (oldLen > 12) {
        const q = Math.floor(oldLen / 4)
        candidates.push(makeCand(scalars.slice(0, q).join("") + scalars.slice(oldLen - q).join("")))
      }
    }

    // 5. Cut-count reductions for stream-cuts
    if (mode === "stream-cuts" && baseCuts.length > 1) {
      candidates.push(makeCand(current.markdown, [oldLen]))
      if (baseCuts.length > 2) {
        const mergedHalf = baseCuts.filter((_, idx) => idx % 2 === 1 || idx === baseCuts.length - 1)
        candidates.push(makeCand(current.markdown, normalizeCuts(mergedHalf, oldLen)))
        const midCut = baseCuts[Math.floor(baseCuts.length / 2)]
        candidates.push(makeCand(current.markdown, normalizeCuts([midCut, oldLen], oldLen)))
      }
    }

    // 6. Shrink `edit` for reuse-blocks
    if (mode === "reuse-blocks" && current.edit && current.edit.length > 2) {
      const eScalars = Array.from(current.edit)
      const eMid = Math.floor(eScalars.length / 2)
      candidates.push(makeCand(current.markdown, null, eScalars.slice(0, eMid).join(""), null))
      candidates.push(makeCand(current.markdown, null, eScalars.slice(eMid).join(""), null))
    }

    // Deduplicate candidates strictly smaller than current
    const seen = new Set()
    const currentScore =
      current.markdown.length +
      (current.edit ? current.edit.length : 0) +
      (current.reopenEdit ? current.reopenEdit.length : 0) +
      (current.plans[0]?.cuts.length ?? 0) * 0.01
    const filtered = []
    for (const cand of candidates) {
      const score =
        cand.markdown.length +
        (cand.edit ? cand.edit.length : 0) +
        (cand.reopenEdit ? cand.reopenEdit.length : 0) +
        (cand.plans[0]?.cuts.length ?? 0) * 0.01
      if (score >= currentScore) continue
      const key = JSON.stringify([cand.markdown, cand.edit, cand.reopenEdit, cand.plans[0]?.cuts ?? []])
      if (seen.has(key)) continue
      seen.add(key)
      filtered.push({ cand, score })
    }
    filtered.sort((a, b) => a.score - b.score)

    const winner = checkCandidates(filtered.slice(0, 24).map((x) => x.cand))
    if (!winner) break
    current = winner.cand
    bestDiff = winner.diff
    targetCls = winner.cls
  }

  return { answer: current, diff: bestDiff, cls: targetCls }
}

export function canonicalSampleKey(sample) {
  return JSON.stringify({
    mode: sample.mode,
    options: sample.options ?? {},
    markdown: sample.markdown,
    cuts: sample.cuts ?? [],
    edit: sample.edit ?? null,
    reopenEdit: sample.reopenEdit ?? null,
    step: sample.step ?? "",
  })
}

export function buildSampleRecord(api, seed, answer, diff) {
  const cuts = diff.mode === "stream-cuts" ? (answer.plans[0]?.cuts ?? []) : []
  const pieces = diff.mode === "stream-cuts" ? slicePieces(answer.markdown, cuts) : []

  // Determine whether TS and Swift agree on the whole-text oracle for stream-cuts.
  let expected = null
  let needsHumanReview = true
  if (diff.mode === "stream-cuts" && diff.swiftWholeDoc) {
    const rawStep = typeof diff.step === "string" ? diff.step : ""
    const colon = rawStep.indexOf(":")
    const baseStep = colon === -1 ? rawStep : rawStep.slice(0, colon)
    const appendMatch = /^append\[(\d+)\]$/.exec(baseStep)
    let tsWhole = null
    try {
      if (appendMatch) {
        const idx = Number(appendMatch[1])
        const prefix = pieces.slice(0, idx + 1).join("")
        const tmp = api.createAnswerDocument()
        tmp.append(prefix)
        tsWhole = stripSnapshot(tmp.snapshot())
      } else if (baseStep === "finish" && answer.edit === null) {
        tsWhole = stripSnapshot(api.parseAnswerDocument(answer.markdown))
      }
    } catch {
      tsWhole = null
    }
    if (tsWhole && exactEqual(tsWhole, diff.swiftWholeDoc)) {
      expected = tsWhole
      needsHumanReview = false
    }
  }

  const hash = createHash("sha256")
    .update(
      JSON.stringify([diff.mode, diff.options ?? {}, answer.markdown, cuts, answer.edit ?? null, diff.step]),
    )
    .digest("hex")
    .slice(0, 8)

  return {
    name: `parity-${seed}-${diff.mode}-${hash}`,
    seed,
    mode: diff.mode,
    options: diff.options ?? {},
    markdown: answer.markdown,
    cuts,
    pieces,
    edit: answer.edit ?? null,
    reopenEdit: answer.reopenEdit ?? null,
    step: diff.step,
    tsOutput: diff.tsOutput,
    swiftOutput: diff.swiftOutput,
    expected,
    needsHumanReview,
  }
}

export function upsertParitySamples(outPath, newSamples) {
  let existing = []
  if (existsSync(outPath)) {
    const raw = readFileSync(outPath, "utf8").trim()
    if (raw) {
      const parsed = JSON.parse(raw)
      if (!Array.isArray(parsed)) {
        throw new Error(`Expected JSON array in ${outPath}`)
      }
      existing = parsed
    }
  }
  const seen = new Set(existing.map(canonicalSampleKey))
  let added = 0
  for (const sample of newSamples) {
    const key = canonicalSampleKey(sample)
    if (seen.has(key)) continue
    seen.add(key)
    existing.push(sample)
    added++
  }
  mkdirSync(dirname(outPath), { recursive: true })
  writeFileSync(outPath, JSON.stringify(existing, null, 2) + "\n")
  return { total: existing.length, added }
}

export async function runParityFuzz(opts = {}) {
  const {
    seed = utcDateSeed(),
    count = 500,
    cuts = 3,
    outSamples = DEFAULT_SAMPLES_PATH,
    tsModule = join(ROOT, "dist", "index.js"),
    maxShrink = 25,
    maxSamples = null,
    swiftRunner: customSwiftRunner = null,
  } = opts

  const startedAt = Date.now()
  console.log(`seed: ${seed}`)

  if (!existsSync(tsModule)) {
    throw new Error(`TypeScript module not found at ${tsModule} (run npm run build first)`)
  }
  const api = await import(pathToFileURL(tsModule).href)

  const answers = generateParityAnswers({ count, seed, cutsPerAnswer: cuts })
  const corpus = []
  const tsSelfDiffs = []

  for (const answer of answers) {
    const { corpusCase, selfDiffs } = evaluateAnswerTS(api, answer, { selfCheck: true })
    corpus.push(corpusCase)
    for (const d of selfDiffs) tsSelfDiffs.push(d)
  }

  const workTmp = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "oam-parity-fuzz-"))
  try {
    const corpusPath = join(workTmp, "corpus.json")
    const outPath = join(workTmp, "swift-diffs.json")
    const swiftChangesPath = join(workTmp, "swift-changes.ndjson")
    writeFileSync(corpusPath, JSON.stringify(corpus))

    const swiftRunner = customSwiftRunner ?? new SwiftParityRunner(workTmp)
    const swiftDiffs = swiftRunner.runCorpus({
      corpusPath,
      corpus,
      outPath,
      swiftChangesPath,
      recordOnly: true,
    })
    const swiftTotalDiffs = Math.max(swiftRunner.lastTotalDiffs ?? swiftDiffs.length, swiftDiffs.length)
    const swiftOmitted = Math.max(0, swiftTotalDiffs - swiftDiffs.length)

    const replayResult = replaySwiftChangesInTS(api, corpus, swiftChangesPath)
    const allDiffs = [...tsSelfDiffs, ...swiftDiffs, ...replayResult.diffs]
    const totalDivergences = tsSelfDiffs.length + swiftTotalDiffs + replayResult.diffs.length

    const totalCutPlans = answers.reduce((acc, a) => acc + a.plans.length, 0)
    const totalAppendSteps = answers.reduce(
      (acc, a) => acc + a.plans.reduce((s, p) => s + p.cuts.length, 0),
      0,
    )

    if (totalDivergences === 0) {
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2)
      console.log(
        `parity-fuzz PASS: seed=${seed} answers=${count} cutPlans=${totalCutPlans} appendSteps=${totalAppendSteps} swiftToTsV1=${replayResult.replayedV1} swiftToTsV2=${replayResult.replayedV2} divergences=0 (${elapsedSec}s)`,
      )
      return {
        ok: true,
        seed,
        answers: count,
        cutPlans: totalCutPlans,
        appendSteps: totalAppendSteps,
        swiftToTsV1: replayResult.replayedV1,
        swiftToTsV2: replayResult.replayedV2,
        divergences: 0,
        signatures: 0,
        samplesAdded: 0,
        shrunk: 0,
        unshrunk: 0,
        omitted: 0,
      }
    }

    // Examine ALL raw divergences without slicing, deduplicate exact (id, mode, planIndex, step),
    // then classify and group by fault signature so rare faults are never hidden behind a common fault.
    const uniqueRaw = []
    const rawSeen = new Set()
    const answerDiffModes = new Map()
    for (const d of allDiffs) {
      const k = `${d.id}|${d.mode}|${d.planIndex ?? ""}|${d.step}`
      if (rawSeen.has(k)) continue
      rawSeen.add(k)
      uniqueRaw.push(d)
      let modeSet = answerDiffModes.get(d.id)
      if (!modeSet) {
        modeSet = new Set()
        answerDiffModes.set(d.id, modeSet)
      }
      modeSet.add(d.mode)
    }

    const groupMap = new Map()
    for (const d of uniqueRaw) {
      const baseAnswer = answers[d.id]
      if (!baseAnswer) continue
      const cls = classifyDiff(d)
      const cascadedFromDoc =
        (d.mode === "write-markdown" || d.mode === "reuse-blocks") &&
        (answerDiffModes.get(d.id)?.has("whole-document") ?? false)
      const groupKey = `${cls.signature}|cascaded=${cascadedFromDoc ? 1 : 0}`
      const prepared = prepareAnswerForDiff(baseAnswer, d)
      const score = answerComplexityScore(prepared)
      let group = groupMap.get(groupKey)
      if (!group) {
        group = {
          groupKey,
          mode: d.mode,
          cascadedFromDoc,
          cls,
          count: 0,
          rep: d,
          repAnswer: baseAnswer,
          repPrepared: prepared,
          repScore: score,
        }
        groupMap.set(groupKey, group)
      }
      group.count++
      if (score < group.repScore) {
        group.rep = d
        group.repAnswer = baseAnswer
        group.repPrepared = prepared
        group.repScore = score
        group.cls = cls
      }
    }

    // Order signature groups round-robin across modes, prioritizing non-cascaded and rarest faults first
    // so rare faults always get shrinking budget ahead of common faults.
    const byMode = new Map()
    for (const group of groupMap.values()) {
      let list = byMode.get(group.mode)
      if (!list) {
        list = []
        byMode.set(group.mode, list)
      }
      list.push(group)
    }
    const modeNames = [...byMode.keys()].sort()
    for (const m of modeNames) {
      byMode.get(m).sort((a, b) => {
        if (a.cascadedFromDoc !== b.cascadedFromDoc) return a.cascadedFromDoc ? 1 : -1
        if (a.count !== b.count) return a.count - b.count
        if (a.repScore !== b.repScore) return a.repScore - b.repScore
        return a.groupKey.localeCompare(b.groupKey)
      })
    }
    const orderedGroups = []
    for (let idx = 0; ; idx++) {
      let addedInRound = false
      for (const m of modeNames) {
        const list = byMode.get(m)
        if (idx < list.length) {
          orderedGroups.push(list[idx])
          addedInRound = true
        }
      }
      if (!addedInRound) break
    }

    const knownSignatures = new Set(orderedGroups.map((g) => g.cls.signature))
    const capturedSamples = []
    let shrunkCount = 0
    let unshrunkCount = 0
    let omittedGroups = 0

    for (const group of orderedGroups) {
      if (maxSamples !== null && capturedSamples.length >= maxSamples) {
        omittedGroups++
        continue
      }
      if (shrunkCount < maxShrink) {
        const forbidden = new Set()
        for (const sig of knownSignatures) {
          if (sig !== group.cls.signature) forbidden.add(sig)
        }
        const shrunk = shrinkDivergence(api, swiftRunner, workTmp, group.repAnswer, group.rep, {
          targetCls: group.cls,
          forbiddenSignatures: forbidden,
        })
        knownSignatures.add(shrunk.cls.signature)
        capturedSamples.push(buildSampleRecord(api, seed, shrunk.answer, shrunk.diff))
        shrunkCount++
      } else {
        capturedSamples.push(buildSampleRecord(api, seed, group.repPrepared, group.rep))
        unshrunkCount++
      }
    }

    const omitted = omittedGroups + swiftOmitted
    const { total, added } = upsertParitySamples(outSamples, capturedSamples)
    const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2)
    console.error(
      `parity-fuzz FAIL: seed=${seed} answers=${count} divergences=${totalDivergences} signatures=${orderedGroups.length} recorded=${added} shrunk=${shrunkCount} unshrunk=${unshrunkCount} omitted=${omitted} totalSamples=${total} out=${outSamples} (${elapsedSec}s)`,
    )
    for (const s of capturedSamples.slice(0, 5)) {
      console.error(
        `  - ${s.name}: mode=${s.mode} step=${s.step} len=${s.markdown.length} cuts=${s.cuts.length} needsHumanReview=${s.needsHumanReview}`,
      )
    }

    return {
      ok: false,
      seed,
      answers: count,
      cutPlans: totalCutPlans,
      appendSteps: totalAppendSteps,
      swiftToTsV1: replayResult.replayedV1,
      swiftToTsV2: replayResult.replayedV2,
      divergences: totalDivergences,
      signatures: orderedGroups.length,
      samplesAdded: added,
      shrunk: shrunkCount,
      unshrunk: unshrunkCount,
      omitted,
      totalSamples: total,
      outSamples,
    }
  } finally {
    rmSync(workTmp, { recursive: true, force: true })
  }
}

function isEntrypoint(metaUrl) {
  if (!process.argv[1]) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(metaUrl))
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(metaUrl)
  }
}

if (isEntrypoint(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2))
    const result = await runParityFuzz(opts)
    process.exit(result.ok ? 0 : 1)
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  }
}
