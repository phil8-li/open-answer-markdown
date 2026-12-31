// Blocks to Markdown and back, and old blocks in the place of equal new ones.
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { test } from "node:test"
import assert from "node:assert/strict"
import { isDeepStrictEqual } from "node:util"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FIXTURES = path.join(HERE, "Tests/AnswerMarkdownTests")

const api = await import(pathToFileURL(path.join(HERE, "dist/index.js")).href)
const {
  answerSnapshotBlocks,
  createAnswerDocument,
  parseAnswerDocument,
  writeAnswerMarkdown,
  reuseAnswerBlocks,
} = api

const CASES = JSON.parse(readFileSync(path.join(FIXTURES, "roundtrip-cases.json"), "utf8"))
const RANDOM_DOCS = Number(process.env.ANSWER_ROUND_TRIPS || 10_000)
const SEED = 20261231

const plain = (value) => JSON.parse(JSON.stringify(value))

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function maxBacktickFenceRun(markdown) {
  let max = 0
  for (const line of markdown.split("\n")) {
    const m = /^\s*(`{3,})/.exec(line)
    if (m && m[1].length > max) max = m[1].length
  }
  return max
}

function countReusedRefs(previous, reused) {
  const prevSet = new Set(previous)
  let count = 0
  const seen = new Set()
  for (const item of reused) {
    if (prevSet.has(item)) {
      assert.ok(!seen.has(item), "duplicate reuse of the same previous object reference")
      seen.add(item)
      count++
    }
  }
  return count
}

test("the writer and reuse are exported and handle empty input cleanly", () => {
  assert.equal(typeof writeAnswerMarkdown, "function", "writeAnswerMarkdown must be exported from index")
  assert.equal(typeof reuseAnswerBlocks, "function", "reuseAnswerBlocks must be exported from index")
  assert.equal(writeAnswerMarkdown([]), "")
  assert.deepEqual(reuseAnswerBlocks([], []), [])
})

test("roundtrip-cases.json: blocks and nodes round-trip identically", () => {
  assert.ok(CASES.length >= 20, `expected >= 20 shared roundtrip cases, got ${CASES.length}`)

  for (const entry of CASES) {
    const snap1 = parseAnswerDocument(entry.markdown)
    const blocks1 = deepFreeze(answerSnapshotBlocks(snap1))

    const writtenBlocks = writeAnswerMarkdown(blocks1)
    if (blocks1.length === 0) {
      assert.equal(writtenBlocks, "", `${entry.name}: empty blocks must write empty string`)
    } else {
      assert.ok(!writtenBlocks.endsWith("\n"), `${entry.name}: output must not end with a newline`)
    }

    if (entry.minFenceTicks) {
      const actualTicks = maxBacktickFenceRun(writtenBlocks)
      assert.ok(
        actualTicks >= entry.minFenceTicks,
        `${entry.name}: expected fence >= ${entry.minFenceTicks} backticks, got ${actualTicks}\n${writtenBlocks}`,
      )
    }

    const snap2 = parseAnswerDocument(writtenBlocks)
    const blocks2 = answerSnapshotBlocks(snap2)
    assert.deepEqual(
      plain(blocks2),
      plain(blocks1),
      `${entry.name}: parse -> write(blocks) -> parse diverged\nwritten:\n${writtenBlocks}`,
    )

    // Idempotence on second write
    const writtenAgain = writeAnswerMarkdown(blocks2)
    assert.equal(writtenAgain, writtenBlocks, `${entry.name}: writeAnswerMarkdown is not idempotent`)

    // Node overload preserves blocks and marks
    const writtenNodes = writeAnswerMarkdown(snap1.nodes)
    const snap3 = parseAnswerDocument(writtenNodes)
    assert.deepEqual(
      plain(answerSnapshotBlocks(snap3)),
      plain(blocks1),
      `${entry.name}: parse -> write(nodes) -> parse blocks diverged`,
    )
    if (entry.checkMarks) {
      assert.deepEqual(
        plain(snap3.nodes.map((n) => n.marks)),
        plain(snap1.nodes.map((n) => n.marks)),
        `${entry.name}: parse -> write(nodes) -> parse marks diverged`,
      )
    }
  }
})

test("code block fence lengthening for 3, 4, 5, and 7 backticks", () => {
  assert.equal(typeof writeAnswerMarkdown, "function", "writeAnswerMarkdown must be exported")
  for (const ticks of [3, 4, 5, 7]) {
    const inner = "`".repeat(ticks)
    for (const lang of [undefined, "md", "ts"]) {
      const bodies = [
        `${inner}\nline inside\n${inner}`,
        `prefix ${inner} middle\n${inner}js\ncode\n${inner}`,
        inner,
      ]
      for (const text of bodies) {
        const block = deepFreeze(lang ? { type: "code", text, lang } : { type: "code", text })
        const md = writeAnswerMarkdown([block])
        assert.ok(!md.endsWith("\n"), `ticks=${ticks}: trailing newline`)
        const fenceLen = maxBacktickFenceRun(md)
        assert.ok(
          fenceLen >= ticks + 1,
          `ticks=${ticks} lang=${lang}: fence length ${fenceLen} must be >= ${ticks + 1}\n${md}`,
        )
        const reparsed = answerSnapshotBlocks(parseAnswerDocument(md))
        assert.deepEqual(plain(reparsed), [plain(block)], `ticks=${ticks} lang=${lang}: round-trip mismatch\n${md}`)
      }
    }
  }
})

test(`seeded random round-trip corpus (${RANDOM_DOCS} documents)`, () => {
  assert.equal(typeof writeAnswerMarkdown, "function", "writeAnswerMarkdown must be exported")
  const rand = mulberry32(SEED)
  const pick = (arr) => arr[Math.floor(rand() * arr.length)]

  const inlineAtoms = [
    "rain",
    "coastal trail",
    "reading notes",
    "v1.2",
    "東京",
    "café",
    "cafe\u0301",
    "🌧️",
    "👩‍💻",
    "🇫🇷",
    "**bold text**",
    "*italic text*",
    "***bold italic***",
    "`code_token`",
    "`a|b`",
    "[guide](https://example.com/docs_(v2)/intro)",
    "[note](ref:doc-1)",
    "**[bold link](https://example.com/x)**",
    "*[ital link](https://example.com/y)*",
    "~~old text~~",
    "a\\*b",
    "100%",
  ]

  const inlineLine = () => {
    const n = 1 + Math.floor(rand() * 4)
    const out = []
    for (let i = 0; i < n; i++) out.push(pick(inlineAtoms))
    return out.join(" ")
  }

  const cellText = () =>
    pick([
      "plain",
      "x\\|y",
      "`a\\|b`",
      "**ok**",
      "*warm*",
      "[log](https://example.com/r_(1))",
      "東京 21°C",
      "left \\| right",
    ])

  const blockMakers = [
    // Paragraph (single or multi-line)
    () => (rand() < 0.7 ? inlineLine() : `${pick(["42.", "-", "Intro"])}\n${inlineLine()}`),
    // Heading 1-3 (plus occasional bold heading or #### prose)
    () => {
      const r = rand()
      if (r < 0.25) return `# ${inlineLine()}`
      if (r < 0.5) return `## ${inlineLine()}`
      if (r < 0.75) return `### ${inlineLine()}`
      if (r < 0.9) return `**Section ${Math.floor(rand() * 50)}:**`
      return `#### ${inlineLine()}`
    },
    // Unordered list (including nested indents and dash-only items)
    () => {
      const count = 1 + Math.floor(rand() * 4)
      const lines = []
      for (let i = 0; i < count; i++) {
        const indent = pick(["", "", "  ", "    "])
        const bullet = pick(["- ", "* "])
        const body = rand() < 0.12 ? "--" : inlineLine()
        lines.push(`${indent}${body === "--" ? "* " : bullet}${body}`)
      }
      return lines.join("\n")
    },
    // Ordered list (default or custom start)
    () => {
      const start = pick([1, 1, 1, 3, 7])
      const count = 1 + Math.floor(rand() * 3)
      const lines = []
      for (let i = 0; i < count; i++) lines.push(`${start + i}. ${inlineLine()}`)
      return lines.join("\n")
    },
    // Quote
    () => `> ${inlineLine()}`,
    // Divider
    () => "---",
    // Table (1 to 3 columns, escaped pipes)
    () => {
      const cols = pick([1, 2, 3])
      const header = "| " + Array.from({ length: cols }, cellText).join(" | ") + " |"
      const sep = "| " + Array.from({ length: cols }, () => "---").join(" | ") + " |"
      const rowCount = 1 + Math.floor(rand() * 3)
      const rows = Array.from(
        { length: rowCount },
        () => "| " + Array.from({ length: cols }, cellText).join(" | ") + " |",
      )
      return [header, sep, ...rows].join("\n")
    },
    // Code block (including 3/4/5 backticks, tildes, math, empty, CR)
    () => {
      const kind = Math.floor(rand() * 6)
      if (kind === 0) return "```js\nconst rain = 3\nreturn rain\n```"
      if (kind === 1) return "````md\n```txt\ninside three\n```\n````"
      if (kind === 2) return "`````md\n````\ninside four\n````\n`````"
      if (kind === 3) return "``````md\n`````\ninside five\n`````\n``````"
      if (kind === 4) return "```math\n$$x + y$$\na^2 + b^2 = c^2\n```"
      return "```\n~~~\nplain code line\n```"
    },
    // Options fence
    () =>
      "```options\n" +
      pick([
        "Compare :: Compare both days :: Useful summary\nStop",
        "- - Bullet item :: Run bullet\n- ```\nContinue :: Next step",
      ]) +
      "\n```",
    // Insights fence
    () =>
      "```insights\n" +
      pick([
        "Total :: 12 mm :: Three stations :: [Open](https://example.com/rain)\nWind :: 20 km/h",
        '[{"label":"A :: B","value":"1 :: 2","description":"note"}]',
      ]) +
      "\n```",
    // Chart fence
    () => {
      const kind = pick(["bar", "line", "area", "pie"])
      const vals = kind === "pie" ? [25, 75] : [0, 4.5, -2.25].slice(0, 2)
      const obj = {
        title: pick(["Weekly Rain", "Reading Hours", "東京気温"]),
        kind,
        labels: ["Mon", "Tue"],
        series: [{ label: "Value", values: vals }],
      }
      return "```chart\n" + JSON.stringify(obj) + "\n```"
    },
    // Tools fence
    () =>
      "```tools\n" +
      pick([
        "weather.search :: June\nnotes.list",
        "- - dash.tool :: arg\n- ```",
      ]) +
      "\n```",
    // Context fence
    () => "```context\ndoc-1\nperson-sam\nplugin-weather\n```",
  ]

  let nodeChecks = 0
  for (let i = 0; i < RANDOM_DOCS; i++) {
    const blockCount = 1 + Math.floor(rand() * 5)
    const parts = []
    for (let b = 0; b < blockCount; b++) parts.push(pick(blockMakers)())
    const source = parts.join("\n\n")

    const snap1 = parseAnswerDocument(source)
    const blocks1 = answerSnapshotBlocks(snap1)
    const written = writeAnswerMarkdown(blocks1)
    if (blocks1.length > 0) {
      assert.ok(!written.endsWith("\n"), `doc #${i}: written markdown ended with newline`)
    }
    const snap2 = parseAnswerDocument(written)
    const blocks2 = answerSnapshotBlocks(snap2)
    assert.deepEqual(
      plain(blocks2),
      plain(blocks1),
      `doc #${i} (seed=${SEED}) failed round-trip.\nSource:\n${source}\nWritten:\n${written}`,
    )

    // Check node marks round-trip on 10% of the corpus (1,000 docs).
    if (i % 10 === 0) {
      nodeChecks++
      const writtenNodes = writeAnswerMarkdown(snap1.nodes)
      const snapNodes = parseAnswerDocument(writtenNodes)
      assert.deepEqual(
        plain(answerSnapshotBlocks(snapNodes)),
        plain(blocks1),
        `doc #${i}: node write blocks mismatch`,
      )
      assert.deepEqual(
        plain(snapNodes.nodes.map((n) => n.marks)),
        plain(snap1.nodes.map((n) => n.marks)),
        `doc #${i}: node write marks mismatch`,
      )
    }
  }
  console.log(`round trips: ${RANDOM_DOCS}/${RANDOM_DOCS} random docs, ${nodeChecks} node-mark checks`)
})

test("structural reuse: 500-block document preserves 499/500 strict === references across all edit positions", () => {
  assert.equal(typeof reuseAnswerBlocks, "function", "reuseAnswerBlocks must be exported")

  function makeBlockMarkdown(i, suffix = "") {
    switch (i % 7) {
      case 0:
        return `Paragraph ${i} with **bold** and *italic* notes${suffix}.`
      case 1:
        return `${"#".repeat((i % 3) + 1)} Heading ${i}${suffix}`
      case 2:
        return `- List item ${i}a${suffix}\n- List item ${i}b`
      case 3:
        return `1. Step ${i}a${suffix}\n2. Step ${i}b`
      case 4:
        return `| Col A | Col B |\n| --- | --- |\n| row-${i}${suffix} | val-${i} |`
      case 5:
        return `\`\`\`js\nconst block_${i} = "${i}${suffix}"\n\`\`\``
      default:
        return `> Quote note ${i}${suffix}`
    }
  }

  const baseSources = Array.from({ length: 500 }, (_, i) => makeBlockMarkdown(i))
  const snapOld = parseAnswerDocument(baseSources.join("\n\n"))
  const blocksOld = deepFreeze(answerSnapshotBlocks(snapOld))
  assert.equal(blocksOld.length, 500, "fixture must produce exactly 500 blocks")

  // 1. 0 edits -> 500 / 500 reused
  {
    const snapSame = parseAnswerDocument(baseSources.join("\n\n"))
    const blocksSame = deepFreeze(answerSnapshotBlocks(snapSame))
    const reused = reuseAnswerBlocks(blocksOld, blocksSame)
    assert.equal(reused.length, 500)
    assert.notEqual(reused, blocksOld, "must return a new array")
    assert.notEqual(reused, blocksSame, "must return a new array")
    assert.equal(countReusedRefs(blocksOld, reused), 500, "0 edits must reuse 500/500 blocks")
    for (let i = 0; i < 500; i++) assert.strictEqual(reused[i], blocksOld[i])

    const snapReused = reuseAnswerBlocks(snapOld, snapSame)
    assert.equal(countReusedRefs(snapOld.nodes, snapReused.nodes), 500, "0 edits snapshot must reuse 500/500 nodes")
  }

  // 2. Edit 1 block at beginning (0), middle (250), end (499) -> 499 / 500 strict === reused
  for (const editIdx of [0, 250, 499]) {
    const edited = [...baseSources]
    edited[editIdx] = makeBlockMarkdown(editIdx, "-edited")
    const snapNew = parseAnswerDocument(edited.join("\n\n"))
    const blocksNew = deepFreeze(answerSnapshotBlocks(snapNew))
    assert.equal(blocksNew.length, 500)

    const reused = reuseAnswerBlocks(blocksOld, blocksNew)
    assert.equal(reused.length, 500)
    assert.deepEqual(plain(reused), plain(blocksNew), `edit@${editIdx}: content diverged`)
    assert.equal(countReusedRefs(blocksOld, reused), 499, `edit@${editIdx}: expected 499/500 reused`)
    assert.notStrictEqual(reused[editIdx], blocksOld[editIdx], `edit@${editIdx}: edited block must not reuse old ref`)
    for (let i = 0; i < 500; i++) {
      if (i !== editIdx) assert.strictEqual(reused[i], blocksOld[i], `edit@${editIdx}: block ${i} lost reference identity`)
    }

    // Snapshot overload: 499/500 nodes strictly reused, edited node keeps its old key (same type)
    const snapReused = reuseAnswerBlocks(snapOld, snapNew)
    assert.equal(snapReused.revision, snapNew.revision)
    assert.equal(snapReused.finished, snapNew.finished)
    assert.equal(snapReused.withheld, snapNew.withheld)
    assert.equal(countReusedRefs(snapOld.nodes, snapReused.nodes), 499, `snapshot edit@${editIdx}: expected 499/500 reused`)
    assert.equal(snapReused.nodes[editIdx].key, snapOld.nodes[editIdx].key, `snapshot edit@${editIdx}: same-type edited block keeps old key`)
    assert.deepEqual(plain(answerSnapshotBlocks(snapReused)), plain(blocksNew))
  }

  // 3. Insert 1 block at beginning (0), middle (250), end (500) -> 500 / 501 strict === reused
  for (const insertIdx of [0, 250, 500]) {
    const edited = [...baseSources]
    edited.splice(insertIdx, 0, "Inserted travel note paragraph.")
    const snapNew = parseAnswerDocument(edited.join("\n\n"))
    const blocksNew = deepFreeze(answerSnapshotBlocks(snapNew))
    assert.equal(blocksNew.length, 501)

    const reused = reuseAnswerBlocks(blocksOld, blocksNew)
    assert.equal(reused.length, 501)
    assert.deepEqual(plain(reused), plain(blocksNew), `insert@${insertIdx}: content diverged`)
    assert.equal(countReusedRefs(blocksOld, reused), 500, `insert@${insertIdx}: expected 500/501 reused`)

    const snapReused = reuseAnswerBlocks(snapOld, snapNew)
    assert.equal(countReusedRefs(snapOld.nodes, snapReused.nodes), 500, `snapshot insert@${insertIdx}: expected 500/501 reused`)
    const keys = snapReused.nodes.map((n) => n.key)
    assert.equal(new Set(keys).size, keys.length, `snapshot insert@${insertIdx}: duplicate node keys`)
  }

  // 4. Delete 1 block at beginning (0), middle (250), end (499) -> 499 / 499 strict === reused
  for (const deleteIdx of [0, 250, 499]) {
    const edited = [...baseSources]
    edited.splice(deleteIdx, 1)
    const snapNew = parseAnswerDocument(edited.join("\n\n"))
    const blocksNew = deepFreeze(answerSnapshotBlocks(snapNew))
    assert.equal(blocksNew.length, 499)

    const reused = reuseAnswerBlocks(blocksOld, blocksNew)
    assert.equal(reused.length, 499)
    assert.deepEqual(plain(reused), plain(blocksNew), `delete@${deleteIdx}: content diverged`)
    assert.equal(countReusedRefs(blocksOld, reused), 499, `delete@${deleteIdx}: expected 499/499 reused`)

    const snapReused = reuseAnswerBlocks(snapOld, snapNew)
    assert.equal(countReusedRefs(snapOld.nodes, snapReused.nodes), 499, `snapshot delete@${deleteIdx}: expected 499/499 reused`)
  }

  // 5. All 500 blocks edited -> 0 / 500 reused
  {
    const allEdited = Array.from({ length: 500 }, (_, i) => makeBlockMarkdown(i, "-completely-new"))
    const snapNew = parseAnswerDocument(allEdited.join("\n\n"))
    const blocksNew = deepFreeze(answerSnapshotBlocks(snapNew))
    const reused = reuseAnswerBlocks(blocksOld, blocksNew)
    assert.equal(reused.length, 500)
    assert.deepEqual(plain(reused), plain(blocksNew))
    assert.equal(countReusedRefs(blocksOld, reused), 0, "all edits must reuse 0/500 blocks")
  }
})

test("structural reuse edge cases: no duplicate reuse, undefined vs absent keys, UTF-16 & -0 exactness", () => {
  assert.equal(typeof reuseAnswerBlocks, "function", "reuseAnswerBlocks must be exported")

  // Duplicate blocks in next with only one copy in previous: old ref must appear at most once.
  const oldOne = deepFreeze([{ type: "p", runs: [{ text: "repeat" }] }])
  const nextTwo = deepFreeze([
    { type: "p", runs: [{ text: "repeat" }] },
    { type: "p", runs: [{ text: "repeat" }] },
  ])
  const reusedDup = reuseAnswerBlocks(oldOne, nextTwo)
  assert.equal(reusedDup.length, 2)
  assert.equal(countReusedRefs(oldOne, reusedDup), 1, "one old block must not be reused twice")
  assert.notStrictEqual(reusedDup[0], reusedDup[1], "result must not place the same old object twice")

  // Key with undefined equals absent key (blocks from JSON store).
  const oldCode = deepFreeze([{ type: "code", text: "let a = 1" }])
  const nextCode = deepFreeze([{ type: "code", text: "let a = 1", lang: undefined }])
  const reusedCode = reuseAnswerBlocks(oldCode, nextCode)
  assert.strictEqual(reusedCode[0], oldCode[0], "absent optional key must match undefined optional key")

  // Exact UTF-16: NFD e + U+0301 != NFC é.
  const oldNfd = deepFreeze([{ type: "p", runs: [{ text: "cafe\u0301" }] }])
  const nextNfc = deepFreeze([{ type: "p", runs: [{ text: "caf\u00e9" }] }])
  const reusedUnicode = reuseAnswerBlocks(oldNfd, nextNfc)
  assert.notStrictEqual(reusedUnicode[0], oldNfd[0], "NFD and NFC must not be treated as equal")

  // Exact Object.is for numbers: 0 vs -0 in chart values.
  const oldChart = deepFreeze([
    { type: "chart", title: "Delta", kind: "bar", labels: ["A"], series: [{ label: "S", values: [0] }] },
  ])
  const nextChart = deepFreeze([
    { type: "chart", title: "Delta", kind: "bar", labels: ["A"], series: [{ label: "S", values: [-0] }] },
  ])
  const reusedChart = reuseAnswerBlocks(oldChart, nextChart)
  assert.notStrictEqual(reusedChart[0], oldChart[0], "0 and -0 must not be treated as equal (Object.is)")
})

const readCases = (name) => JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), "utf8"))
const withoutFacts = ({ settled, block, marks }) => plain({ settled, block, marks })

test("write-cases.json: the text is the same in both languages", () => {
  for (const { name, markdown, written } of readCases("write-cases")) {
    const { nodes } = parseAnswerDocument(markdown)
    assert.equal(writeAnswerMarkdown(nodes), written, name)
    assert.deepEqual(parseAnswerDocument(written).nodes.map(withoutFacts), nodes.map(withoutFacts), name)
  }
})

test("short and generated texts have the same blocks and marks after they were written", () => {
  const check = (text) => {
    const nodes = parseAnswerDocument(text).nodes
    for (const written of [writeAnswerMarkdown(nodes), writeAnswerMarkdown(nodes.map((node) => node.block))]) {
      const [before, after] = [nodes, parseAnswerDocument(written).nodes].map((list) => plain(list.map((node) => node.block)))
      if (!isDeepStrictEqual(before, after)) assert.fail(`${JSON.stringify(text)} was written as ${JSON.stringify(written)}`)
    }
    assert.deepEqual(parseAnswerDocument(writeAnswerMarkdown(nodes)).nodes.map(withoutFacts), nodes.map(withoutFacts))
  }
  const units = ["-", " ", "\n", "a", "1", ".", "*", "`", "|", ">", "#", "$", "\\", "_"]
  const grow = (text, more) => {
    check(text)
    if (more) for (const unit of units) grow(text + unit, more - 1)
  }
  grow("", 4)
  // Bold links under a marker, with stars at each place where a line can end.
  const words = ["**", "**:", "**b", "b**", "b**:", "**[b", "b\\**", "-"]
  for (const start of ["42.\n", "-\n", "42.\n-\n"]) for (const end of ["", ":"]) for (const target of ["", "ref:"]) for (const one of words) for (const two of words) {
    for (const first of [" ", "\n"]) for (const second of [" ", "\n"]) for (const third of [" ", "\n"]) {
      for (const middle of ["](TARGET", " ](TARGET", "](TARGETb "]) {
        const link = middle.replace("TARGET", target)
        check(`${start}**[a${first}${one}${second}${two}${third}c${link}d)**${end}`)
        check(`${start}**[a${first}${one}${link}d${second}${two}${third}e)**${end}`)
        check(`${start}**[a${link}d${first}${one}${second}${two}${third}e)**${end}`)
      }
    }
  }
  const rand = mulberry32(SEED + 1)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const atoms = [...units, " ", "\n", "\n\n", "\r", "\r\n", "\u2028", "\t", "- ", "42.\n", "-\n", "#\n", "\n**", "**\n", "**[a b*", "**", "***",
    "[a](b)", "](", "[", "]", "(", ")", "$$", "\\[", "\\]", "```", "````", "\n```\n", "```options\n", "```Tools:\n", "```chart\n\n\n```\n",
    "```context:a\ndoc-1\n```\n", " :: ", "::", "a :: b\n", "| --- | --- |\n", "12345678901. ", "\u00a0", "👩‍💻", "doc-1", "ref:x"]
  for (let i = 0; i < 40_000; i++) check(Array.from({ length: 1 + Math.floor(rand() * 16) }, () => pick(atoms)).join(""))
})

test("the writer does not throw for blocks that a host made", () => {
  const blocks = deepFreeze([
    { type: "p", runs: [] }, { type: "p", runs: [{ text: "2*3*4" }] }, { type: "table", header: [], rows: [[]] }, { type: "list", items: [[]] },
    { type: "quote", runs: [{ text: "a", link: true }, { text: "b", href: "c" }, { text: "d", code: true, bold: true }] },
    { type: "p", runs: [{ text: "both", bold: true, italic: true }, { text: "e", bold: true, italic: true, ref: "doc-1" }] },
    { type: "code", text: "`".repeat(200_000) + " `".repeat(200_000) }, { type: "options", options: [{ label: "A", prompt: "A", rationale: "" }] },
  ])
  for (const text of ["a".repeat(3_000_000), "\\".repeat(3_000_000), "**[a ".repeat(100_000), `a** ${"**b ".repeat(100_000)}`]) for (const link of [{}, { link: true, href: `${text} b` }, { ref: text }]) {
    writeAnswerMarkdown([{ type: "p", runs: [{ text: "42. " }, { text, bold: true, ...link }] }])
  }
  const text = "https://a.example/("
  const adjacent = [{ text, href: text, link: true }, { text: "b", code: true }]
  assert.equal(writeAnswerMarkdown([{ type: "p", runs: adjacent }]), "[https://a.example/(](https://a.example/\\()\x60b\x60")
  const written = writeAnswerMarkdown(blocks)
  assert.ok(written.startsWith("\n\n2*3*4\n\n|  |\n|\n|  |\n\n-\n\n> [a]()[b](c)**`d`**\n\n***both******[e](ref:doc-1)***\n\n" + "`".repeat(200_001) + "\n"))
})

test("reuse-cases.json: old nodes stay, and changed nodes between them keep the old key", () => {
  for (const { name, previous, next, keys, old } of readCases("reuse-cases")) {
    const [before, after] = [parseAnswerDocument(previous), parseAnswerDocument(next)]
    const result = reuseAnswerBlocks(before, after)
    assert.deepEqual(result.nodes.map((node) => node.key), keys, name)
    assert.deepEqual(result.nodes.map((node) => (before.nodes.includes(node) ? before.nodes.indexOf(node) : null)), old, name)
    assert.deepEqual(result.nodes.map(({ key, ...node }) => plain(node)), after.nodes.map(({ key, ...node }) => plain(node)), name)
    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.nodes) && result.nodes.every(Object.isFrozen), name)
    const blocks = reuseAnswerBlocks(before.nodes.map((node) => node.block), after.nodes.map((node) => node.block))
    for (const [i, at] of old.entries()) if (at !== null) assert.equal(blocks[i], before.nodes[at].block, name)
  }
})

test("every equal block is reused once, after any edit", () => {
  const rand = mulberry32(SEED + 2)
  const random = (limit) => Math.floor(rand() * limit)
  const make = () => ({ type: "p", runs: [{ text: `text ${random(12)}`, ...(random(3) ? {} : { bold: true }) }] })
  // The order of keys is another one in some databases, and says nothing.
  const copy = ({ type, runs }) => (random(2) ? plain({ type, runs }) : { runs: runs.map(({ text, bold }) => ({ bold, text })), type })
  const count = (blocks) => {
    const counts = new Map()
    for (const { runs: [{ text, bold }] } of blocks) counts.set(`${text} ${!!bold}`, (counts.get(`${text} ${!!bold}`) ?? 0) + 1)
    return counts
  }
  for (let round = 0; round < 3_000; round++) {
    const previous = deepFreeze(Array.from({ length: random(14) }, make))
    const next = previous.map((block) => (random(5) ? block : copy(block)))
    for (let edits = random(5); edits--;) next.splice(random(next.length + 1), random(3), ...Array.from({ length: random(3) }, () => (previous.length && random(2) ? copy(previous[random(previous.length)]) : make())))
    deepFreeze(next)
    const result = reuseAnswerBlocks(previous, next)
    assert.equal(JSON.stringify(result.map(({ runs }) => runs.map(({ text, bold }) => [text, bold]))), JSON.stringify(next.map(({ runs }) => runs.map(({ text, bold }) => [text, bold]))))
    const [before, after] = [count(previous), count(next)]
    const most = [...before].reduce((sum, [text, times]) => sum + Math.min(times, after.get(text) ?? 0), 0)
    assert.equal(countReusedRefs(previous, result), most)
  }
})

test("snapshots of one document, of an open answer and after a store", () => {
  const document = createAnswerDocument()
  document.append("# Rain\n\nToday")
  const open = document.snapshot()
  document.append(" 4 mm\n\n- boots")
  const later = document.snapshot()
  const result = reuseAnswerBlocks(open, later)
  assert.deepEqual(plain(result), plain(later))
  assert.equal(result.nodes[0], later.nodes[0])

  // Only the flag of the last node is different, so its block is the old one.
  const [half, whole] = [createAnswerDocument(), createAnswerDocument()]
  half.append("a\n\nb")
  whole.append("a\n\nb")
  whole.finish()
  const finished = reuseAnswerBlocks(half.snapshot(), whole.snapshot())
  assert.deepEqual(plain(finished), plain(whole.snapshot()))
  assert.equal(finished.nodes[1].settled, true)
  assert.equal(finished.nodes[1].block, half.snapshot().nodes[1].block)

  const stored = JSON.parse(JSON.stringify(later))
  assert.equal(countReusedRefs(stored.nodes, reuseAnswerBlocks(stored, later).nodes), later.nodes.length)

  // An old node that stands twice in a wrong snapshot is used once, and no key stands twice.
  const [first] = later.nodes
  const wrong = { ...later, nodes: [first, first] }
  for (const next of [parseAnswerDocument("# Rain\n\n# Rain"), parseAnswerDocument("# Rain\n\n# Wind"), parseAnswerDocument("# Wind\n\n# Rain\n\n# Rain")]) {
    const { nodes } = reuseAnswerBlocks(wrong, next)
    assert.equal(countReusedRefs([first], nodes), nodes.some((node) => node === first) ? 1 : 0)
    assert.equal(new Set(nodes.map((node) => node.key)).size, nodes.length)
    assert.deepEqual(nodes.map((node) => node.block), next.nodes.map((node) => node.block))
  }

  // A new key is free: no old node and no new node has it.
  const node = (key, text) => ({ key, settled: true, block: { type: text ? "p" : "divider", ...(text ? { runs: [{ text }] } : {}) } })
  const snapshot = (...nodes) => deepFreeze({ v: 1, revision: 1, finished: true, withheld: 0, nodes })
  const { nodes } = reuseAnswerBlocks(snapshot(node("3", "a"), node("3.1", "b")), snapshot(node("3"), node("5", "a"), node("8", "b"), node("3.2", "c")))
  assert.deepEqual(nodes.map(({ key }) => key), ["3.3", "3", "3.1", "3.2"])
})

test("reuse is exact, and does not get slow or deep", () => {
  const code = (text) => ({ type: "code", text })
  const chart = (kind, value = 0) => ({ type: "chart", title: "a", kind, labels: ["b"], series: [{ label: "c", values: [value] }] })
  let deep = "bar"
  for (let i = 0; i < 100_000; i++) deep = [deep]
  const pairs = [[code("0"), code("00")], [chart("bar"), chart("bar", -0)], [chart("bar"), chart(["bar"])], [chart(["bar"]), chart([["bar"]])], [code("a"), { type: "code", text: "a", lang: "" }]]
  // Fields and numbers of a host, where the content of one must not look like the content of the other.
  const p = { type: "p", runs: [{ text: "a" }] }
  pairs.push([{ ...p, a: [23] }, { ...p, a: Array.from({ length: 11 }).reduce((value) => [value], [3]) }], [{ ...p, a: 1, b: 2 }, { ...p, "a0:1,b": 2 }],
    [{ ...p, a: 1, b: 2 }, { ...p, "a01,b": 2 }], [{ ...p, "a\"0:1,\"b": 2 }, { ...p, a: 1, b: 2 }], [{ ...p, a: [1] }, { ...p, a: 11 }])
  // Alone, and behind another block, where the content is looked up.
  for (const [a, b] of pairs) for (const more of [[], [code("x")]]) assert.equal(reuseAnswerBlocks([...more, a], [b, ...more])[0], b)
  const one = code("x")
  const twice = reuseAnswerBlocks([one, one], [code("x"), code("x")])
  assert.equal(twice[0], one)
  assert.notEqual(twice[1], one)
  const old = [code("x"), chart(deep)]
  assert.equal(reuseAnswerBlocks(old, [chart(copyArrays(deep)), code("x")])[0], old[1])
  const blocks = Array.from({ length: 50_000 }, (_, i) => code(`${i}`))
  const start = performance.now()
  assert.equal(countReusedRefs(blocks, reuseAnswerBlocks(blocks, plain(blocks).reverse())), blocks.length)
  assert.ok(performance.now() - start < 5_000)
})

/** `structuredClone` has no room for so many arrays. */
function copyArrays(value) {
  let depth = 0
  for (; Array.isArray(value); value = value[0]) depth++
  while (depth--) value = [value]
  return value
}
