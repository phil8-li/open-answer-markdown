import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  ANSWER_BLOCK_SCHEMA_VERSION,
  answerBlockIsObject,
  applyAnswerBlockPatches,
  createAnswerMarkdownStream,
  parseAnswerChart,
  parseAnswerMarkdown,
  validateAnswerBlocks,
} from "./dist/index.js"
import { generateDifferentialCorpus } from "./scripts/generate-corpus.mjs"

const CASES = JSON.parse(readFileSync("Tests/AnswerMarkdownTests/cases.json", "utf8"))
const SCHEMA_V1 = JSON.parse(readFileSync("schema/answer-blocks.v1.json", "utf8"))

/**
 * Lightweight Draft 2020-12 structural checker for schema/answer-blocks.v1.json
 * so the shipped JSON Schema itself is verified against all fixtures with zero
 * external dependencies.
 */
function matchesJsonSchema(value, schema, defs = SCHEMA_V1.$defs) {
  if (schema.$ref) {
    const refName = schema.$ref.replace(/^#\/\$defs\//, "")
    return matchesJsonSchema(value, defs[refName], defs)
  }
  if (schema.oneOf) {
    const matches = schema.oneOf.filter((branch) => matchesJsonSchema(value, branch, defs))
    return matches.length === 1
  }
  if ("const" in schema && value !== schema.const) return false
  if (schema.enum && !schema.enum.includes(value)) return false
  if (schema.type) {
    if (schema.type === "array" && !Array.isArray(value)) return false
    if (
      schema.type === "object" &&
      (typeof value !== "object" || value === null || Array.isArray(value))
    )
      return false
    if (schema.type === "string" && typeof value !== "string") return false
    if (schema.type === "boolean" && typeof value !== "boolean") return false
    if (schema.type === "number" && (typeof value !== "number" || !Number.isFinite(value)))
      return false
    if (schema.type === "integer" && (!Number.isInteger(value) || !Number.isFinite(value)))
      return false
  }
  if (typeof value === "string") {
    const codePoints = Array.from(value).length
    if (schema.minLength !== undefined && codePoints < schema.minLength) return false
    if (schema.maxLength !== undefined && codePoints > schema.maxLength) return false
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return false
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) return false
    if (schema.maxItems !== undefined && value.length > schema.maxItems) return false
    if (schema.items && !value.every((item) => matchesJsonSchema(item, schema.items, defs)))
      return false
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    if (schema.required && !schema.required.every((key) => key in value)) return false
    if (schema.additionalProperties === false && schema.properties) {
      for (const key of Object.keys(value)) {
        if (!(key in schema.properties)) return false
      }
    }
    if (schema.properties) {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (key in value && !matchesJsonSchema(value[key], propSchema, defs)) return false
      }
    }
  }
  return true
}

test("shared cases.json includes all 117 baseline fixtures plus additions", () => {
  assert.ok(CASES.length >= 117)
  assert.equal(CASES.length, 139)
})

for (const { name, markdown, streaming, blocks } of CASES) {
  test(name, () => {
    const parse = createAnswerMarkdownStream({ streaming })
    parse(markdown.slice(0, Math.floor(markdown.length / 2)))
    for (const result of [parseAnswerMarkdown(markdown, { streaming }), parse(markdown)]) {
      const normalized = JSON.parse(JSON.stringify(result))
      assert.deepEqual(normalized, blocks)
      const validation = validateAnswerBlocks(result)
      assert.equal(validation.valid, true, JSON.stringify(validation.errors))
      assert.equal(validation.schemaVersion, ANSWER_BLOCK_SCHEMA_VERSION)
      assert.equal(
        matchesJsonSchema(normalized, SCHEMA_V1),
        true,
        `Fixture ${name} did not match schema/answer-blocks.v1.json`,
      )
    }
  })
}

test("literal Unicode and escaped delimiters preserve the raw text", () => {
  for (const literal of [
    "café*bar", "東京*bar", "cafe\u0301*bar", "🚀*bar", "𐐀*bar", "Read *\u3000bar", "Read *\u00a0bar",
    "2*3=6 and \\*literal\\*", "\\*not italic\\*", "\\`not code\\`", "\\[label](https://example.com)",
    "\\[label](partial",
  ]) {
    for (const streaming of [false, true]) {
      const expected = [{ type: "p", runs: [{ text: literal }] }]
      assert.deepEqual(parseAnswerMarkdown(literal, { streaming }), expected)
      assert.deepEqual(createAnswerMarkdownStream({ streaming }).append(literal).blocks, expected)
    }
  }
})

test("Unicode space after a line-initial star remains a list marker", () => {
  for (const streaming of [false, true]) {
    assert.deepEqual(parseAnswerMarkdown("*\u3000bar", { streaming }), [
      { type: "list", ordered: undefined, items: [[{ text: "bar" }]] },
    ])
  }
})

test("an escaped closing star is not a whole-line bold heading", () => {
  for (const streaming of [false, true]) {
    assert.equal(parseAnswerMarkdown("**not closed\\**:", { streaming })[0].type, "p")
  }
})

test("chart text limits count Unicode code points, not UTF-16 units or graphemes", () => {
  for (const field of ["title", "label", "series"]) {
    for (const size of [239, 240, 241]) {
      const value = "🚀".repeat(size - 2) + "e\u0301"
      const chart = { type: "chart", title: "Report", kind: "bar", labels: ["Q"], series: [{ label: "N", values: [1] }] }
      if (field === "title") chart.title = value
      if (field === "label") chart.labels[0] = value
      if (field === "series") chart.series[0].label = value
      assert.equal(matchesJsonSchema([chart], SCHEMA_V1), size <= 240)
      assert.equal(validateAnswerBlocks([chart]).valid, size <= 240)
      assert.deepEqual(parseAnswerChart(JSON.stringify(chart)), size <= 240 ? chart : null)
    }
  }
})

test("bounded active work on uninterrupted blocks", () => {
  for (const [head, part] of [
    ["", "An **important** result with *more* evidence and `code`. "],
    ["", "**bold** with *italic* and `code`. "],
    ["", "2*3=6 and \\*literal\\* "],
    ["", "`code` at start 👩🏽‍💻. "],
    ["A|B\n--|--\n", "| **alpha** | beta |\n"],
    ["", "- bullet **one**\n"], ["", "> quote *item*\n"],
    ["```ts\n", "  const test = 1;\n"],
  ]) {
    const stream = createAnswerMarkdownStream({ streaming: true })
    const text = head + part.repeat(Math.ceil(102400 / part.length))
    let result
    for (let i = 0; i < text.length; i += 1024) result = stream.append(text.slice(i, i + 1024))
    assert.deepEqual(result.blocks, parseAnswerMarkdown(text, { streaming: true }))
    assert.ok(stream.stats().reparsedChars < text.length * 2, JSON.stringify(stream.stats()))
  }
})

test("the host can replace the context policy in both parsing modes", () => {
  const options = { acceptReference: (id) => id === "custom" }
  const input = "```context\ncustom\ndoc-x\n```"
  for (const parse of [
    (s) => parseAnswerMarkdown(s, options),
    createAnswerMarkdownStream(options),
  ]) {
    assert.deepEqual(parse(input), [{ type: "context", refs: ["custom"] }])
  }
  assert.deepEqual(parseAnswerMarkdown(input), [{ type: "context", refs: ["doc-x"] }])
})

test("createAnswerMarkdownStream isolates cached settled blocks from caller mutations", () => {
  const part1 = [
    "# Heading",
    "",
    "Settled **paragraph**.",
    "",
    "- Item one",
    "",
    "| Col | Val |",
    "| --- | --- |",
    "| A | 1 |",
    "",
    "```chart",
    '{"title":"Sales","kind":["bar"],"labels":["Q1"],"series":[{"label":"Rev","values":[10]}]}',
    "```",
    "",
    "```options",
    "Go :: Go now :: Fast",
    "```",
    "",
    "```insights",
    "KPI :: +5% :: Growth :: [Open](https://example.com)",
    "```",
    "",
    "```tools",
    "search :: query",
    "```",
    "",
    "```context",
    "doc-1",
    "```",
    "",
    "Tail **open",
  ].join("\n")

  const part2 = part1 + "** done"
  const part3 = part2 + "\n\nFinal paragraph."

  const stream = createAnswerMarkdownStream({ streaming: true })

  // First call settles all blocks before the tail; mutate EVERY returned settled block.
  const first = stream(part1)
  first[0].runs[0].text = "HACKED_HEADING"
  first[1].runs[0].text = "HACKED_P"
  first[2].items[0][0].text = "HACKED_LIST"
  first[3].header[0][0].text = "HACKED_TH"
  first[3].rows[0][0][0].text = "HACKED_TD"
  first[4].kind[0] = "pie"
  first[4].labels[0] = "HACKED_LABEL"
  first[4].series[0].values[0] = 99999
  first[5].options[0].label = "HACKED_OPT"
  first[6].items[0].action.href = "javascript:alert(1)"
  first[7].items[0].tool = "HACKED_TOOL"
  first[8].refs.push("doc-injected")
  first.push({ type: "divider" })

  // Second call returns cached blocks — must match fresh parse with zero mutation leakage.
  const second = stream(part2)
  assert.deepEqual(second, parseAnswerMarkdown(part2, { streaming: true }))

  // Mutate blocks returned on a cache-hit call too and verify third call stays intact.
  second[0].runs[0].text = "HACKED_AGAIN"
  second[4].labels.push("EXTRA")
  second[8].refs[0] = "doc-corrupted"

  const third = stream(part3)
  assert.deepEqual(third, parseAnswerMarkdown(part3, { streaming: true }))
})

test("whole-line-bold heading does not capture lines with multiple bold spans", () => {
  const multi = "**a** and **b**\n\n**First** **Second**\n\n**One** and **Two**:"
  const expected = [
    {
      type: "p",
      runs: [{ text: "a", bold: true }, { text: " and " }, { text: "b", bold: true }],
    },
    {
      type: "p",
      runs: [{ text: "First", bold: true }, { text: " " }, { text: "Second", bold: true }],
    },
    {
      type: "p",
      runs: [
        { text: "One", bold: true },
        { text: " and " },
        { text: "Two", bold: true },
        { text: ":" },
      ],
    },
  ]

  for (const streaming of [false, true]) {
    assert.deepEqual(parseAnswerMarkdown(multi, { streaming }), expected)
    const stream = createAnswerMarkdownStream({ streaming })
    stream(multi.slice(0, 10))
    assert.deepEqual(stream(multi), expected)
  }

  // Genuine single whole-line-bold lines remain level-3 headings.
  assert.deepEqual(parseAnswerMarkdown("**Summary:**\n**Summary**:"), [
    { type: "heading", level: 3, runs: [{ text: "Summary:", bold: true }] },
    { type: "heading", level: 3, runs: [{ text: "Summary:", bold: true }] },
  ])
})

test("every code-point and grapheme prefix of mixed Unicode report matches full streaming parse", () => {
  const reportFixture = CASES.find((c) => c.name === "unicode-report-settled")
  assert.ok(reportFixture, "unicode-report-settled fixture must exist")
  const report = reportFixture.markdown
  const codePoints = Array.from(report)
  assert.ok(codePoints.length > 300)

  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })
  const graphemes = Array.from(segmenter.segment(report), (seg) => seg.segment)
  assert.ok(graphemes.length < codePoints.length, "fixture should contain multi-codepoint graphemes")

  const policies = [
    {
      label: "default acceptReference",
      options: { streaming: true },
      expectedContextRefs: ["doc-q3-2026"],
    },
    {
      label: "custom acceptReference",
      options: { streaming: true, acceptReference: (id) => id.startsWith("report:") },
      expectedContextRefs: ["report:q3-fr"],
    },
  ]

  for (const { label, options, expectedContextRefs } of policies) {
    // Every code-point prefix
    const cpStream = createAnswerMarkdownStream(options)
    let prefix = ""
    for (let i = 0; i < codePoints.length; i++) {
      prefix += codePoints[i]
      const streamed = cpStream(prefix)
      const full = parseAnswerMarkdown(prefix, options)
      assert.deepEqual(streamed, full, `${label}: mismatch at code point ${i + 1}`)
    }
    const finalCp = cpStream(report)
    const contextBlock = finalCp.find((b) => b.type === "context")
    assert.deepEqual(contextBlock, { type: "context", refs: expectedContextRefs })

    // Every grapheme boundary prefix
    const graphemeStream = createAnswerMarkdownStream(options)
    let gPrefix = ""
    for (let i = 0; i < graphemes.length; i++) {
      gPrefix += graphemes[i]
      const streamed = graphemeStream(gPrefix)
      const full = parseAnswerMarkdown(gPrefix, options)
      assert.deepEqual(streamed, full, `${label}: mismatch at grapheme ${i + 1}`)
    }
  }
})

test("replacing an earlier settled line invalidates the stream cache with zero stale blocks", () => {
  const stream = createAnswerMarkdownStream({ streaming: true })

  const initial = [
    "# Original Title",
    "",
    "Old opening paragraph.",
    "",
    "- Old bullet one",
    "- Old bullet two",
    "",
    "```ts",
    "const version = 1",
    "```",
    "",
    "Streaming **tail",
  ].join("\n")

  // Settle initial blocks
  const before = stream(initial)
  assert.deepEqual(before, parseAnswerMarkdown(initial, { streaming: true }))

  // Replace the earliest settled heading and remove the old bullet list mid-stream
  const revised = [
    "# Updated Title",
    "",
    "New opening paragraph.",
    "",
    "```ts",
    "const version = 2",
    "```",
    "",
    "Streaming **tail** continued",
  ].join("\n")

  const after = stream(revised)
  const expected = parseAnswerMarkdown(revised, { streaming: true })
  assert.deepEqual(after, expected)
  assert.equal(after[0].type, "heading")
  assert.equal(after[0].runs[0].text, "Updated Title")
  const serialized = JSON.stringify(after)
  assert.equal(serialized.includes("Original Title"), false)
  assert.equal(serialized.includes("Old opening"), false)
  assert.equal(serialized.includes("Old bullet"), false)
  assert.equal(serialized.includes("version = 1"), false)

  // Continue streaming after invalidation to verify re-settling works
  const final = revised + "\n\nClosing note."
  assert.deepEqual(stream(final), parseAnswerMarkdown(final, { streaming: true }))

  // Truncation/shortening also invalidates cleanly
  const shortened = "# Updated Title\n\nShort"
  assert.deepEqual(stream(shortened), parseAnswerMarkdown(shortened, { streaming: true }))
})

test("pipe-containing heading does not prematurely settle before a following table separator", () => {
  const full = "# Col A | Col B\n| --- | --- |\n| 1 | 2 |"
  const stream = createAnswerMarkdownStream({ streaming: true })
  for (let i = 1; i <= full.length; i++) {
    const prefix = full.slice(0, i)
    assert.deepEqual(stream(prefix), parseAnswerMarkdown(prefix, { streaming: true }))
  }
  const final = stream(full)
  assert.equal(final.length, 1)
  assert.equal(final[0].type, "table")
})

test("invalid chart dimensions and incomplete fences degrade cleanly without throwing", () => {
  // 0 labels
  const zeroLabels = JSON.stringify({
    title: "Empty",
    kind: "bar",
    labels: [],
    series: [{ label: "S", values: [] }],
  })
  assert.equal(parseAnswerChart(zeroLabels), null)

  // > 200 labels (201)
  const tooManyLabels = JSON.stringify({
    title: "Too many labels",
    kind: "bar",
    labels: Array.from({ length: 201 }, (_, i) => `L${i}`),
    series: [{ label: "S", values: Array.from({ length: 201 }, (_, i) => i) }],
  })
  assert.equal(parseAnswerChart(tooManyLabels), null)

  // 0 series
  const zeroSeries = JSON.stringify({
    title: "No series",
    kind: "bar",
    labels: ["Q1"],
    series: [],
  })
  assert.equal(parseAnswerChart(zeroSeries), null)

  // > 12 series (13)
  const tooManySeries = JSON.stringify({
    title: "Too many series",
    kind: "line",
    labels: ["Q1"],
    series: Array.from({ length: 13 }, (_, i) => ({ label: `S${i}`, values: [i] })),
  })
  assert.equal(parseAnswerChart(tooManySeries), null)

  // Mismatched lengths
  const mismatched = JSON.stringify({
    title: "Mismatch",
    kind: "area",
    labels: ["Q1", "Q2"],
    series: [{ label: "S", values: [1] }],
  })
  assert.equal(parseAnswerChart(mismatched), null)

  // Non-finite values (raw JSON literal Infinity / NaN + string/null entries)
  assert.equal(
    parseAnswerChart(
      '{"title":"NonFinite","kind":"bar","labels":["Q1"],"series":[{"label":"S","values":[NaN]}]}',
    ),
    null,
  )
  assert.equal(
    parseAnswerChart(
      '{"title":"Inf","kind":"bar","labels":["Q1"],"series":[{"label":"S","values":[1e309]}]}',
    ),
    null,
  )
  assert.equal(
    parseAnswerChart(
      '{"title":"NullVal","kind":"bar","labels":["Q1"],"series":[{"label":"S","values":[null]}]}',
    ),
    null,
  )

  // Negative pie value & multi-series pie (both string and legacy array kind coercion)
  const negativePie = JSON.stringify({
    title: "Neg pie",
    kind: "pie",
    labels: ["A", "B"],
    series: [{ label: "Share", values: [10, -0.5] }],
  })
  assert.equal(parseAnswerChart(negativePie), null)

  const negativeArrayPie = JSON.stringify({
    title: "Neg array pie",
    kind: ["pie"],
    labels: ["A", "B"],
    series: [{ label: "Share", values: [10, -0.5] }],
  })
  assert.equal(parseAnswerChart(negativeArrayPie), null)

  const twoSeriesPie = JSON.stringify({
    title: "Two series pie",
    kind: "pie",
    labels: ["A"],
    series: [
      { label: "S1", values: [1] },
      { label: "S2", values: [2] },
    ],
  })
  assert.equal(parseAnswerChart(twoSeriesPie), null)

  const twoSeriesArrayPie = JSON.stringify({
    title: "Two series array pie",
    kind: ["pie"],
    labels: ["A"],
    series: [
      { label: "S1", values: [1] },
      { label: "S2", values: [2] },
    ],
  })
  assert.equal(parseAnswerChart(twoSeriesArrayPie), null)

  // Valid legacy array-wrapped pie chart still parses and preserves legacy array shape
  const validArrayPie = parseAnswerChart(
    JSON.stringify({
      title: "Valid array pie",
      kind: ["pie"],
      labels: ["A", "B"],
      series: [{ label: "Share", values: [4, 6] }],
    }),
  )
  assert.ok(validArrayPie)
  assert.deepEqual(validArrayPie.kind, ["pie"])
  assert.equal(validateAnswerBlocks([validArrayPie]).valid, true)

  // Invalid charts inside markdown fences fall back to code blocks with lang: "chart"
  for (const badJson of [
    zeroLabels,
    tooManyLabels,
    zeroSeries,
    tooManySeries,
    mismatched,
    negativePie,
    negativeArrayPie,
    twoSeriesPie,
    twoSeriesArrayPie,
  ]) {
    const md = `\`\`\`chart\n${badJson}\n\`\`\``
    const blocks = parseAnswerMarkdown(md)
    assert.deepEqual(blocks, [{ type: "code", lang: "chart", text: badJson }])
    assert.equal(validateAnswerBlocks(blocks).valid, true)
  }

  // Incomplete / unclosed fences in both streaming and settled modes
  const unclosedCases = [
    ["```ts\nconst x = 1", [{ type: "code", lang: "ts", text: "const x = 1" }]],
    ['```chart\n{"title":"Partial"', [{ type: "code", lang: "chart", text: '{"title":"Partial"' }]],
    ["```options\nRun :: Run tests", [{ type: "options", options: [{ label: "Run", prompt: "Run tests" }] }]],
    ["```insights\nLatency :: 12ms", [{ type: "insights", items: [{ label: "Latency", value: "12ms" }] }]],
    ["```tools\nquery :: metrics", [{ type: "tools", items: [{ tool: "query", target: "metrics" }] }]],
    ["```context\ndoc-123", [{ type: "context", refs: ["doc-123"] }]],
    ["```options\n", []],
  ]
  for (const [md, expected] of unclosedCases) {
    for (const streaming of [false, true]) {
      const parsed = parseAnswerMarkdown(md, { streaming })
      const stream = createAnswerMarkdownStream({ streaming })
      stream(md.slice(0, Math.max(1, Math.floor(md.length / 2))))
      const streamed = stream(md)
      assert.deepEqual(JSON.parse(JSON.stringify(parsed)), expected)
      assert.deepEqual(JSON.parse(JSON.stringify(streamed)), expected)
      assert.equal(validateAnswerBlocks(parsed).valid, true)
    }
  }
})

test("ANSWER_BLOCK_SCHEMA_VERSION, schema/answer-blocks.v1.json, and validateAnswerBlocks contract", () => {
  assert.equal(ANSWER_BLOCK_SCHEMA_VERSION, 1)
  assert.equal(SCHEMA_V1["x-schema-version"], ANSWER_BLOCK_SCHEMA_VERSION)
  assert.equal(SCHEMA_V1.$defs.AnswerBlock.oneOf.length, 12)

  // answerBlockIsObject covers structured object blocks only
  assert.equal(answerBlockIsObject({ type: "table", header: [[{ text: "A" }]], rows: [] }), true)
  assert.equal(
    answerBlockIsObject({
      type: "chart",
      title: "T",
      kind: "bar",
      labels: ["A"],
      series: [{ label: "S", values: [1] }],
    }),
    true,
  )
  assert.equal(
    answerBlockIsObject({ type: "options", options: [{ label: "A", prompt: "A" }] }),
    true,
  )
  assert.equal(
    answerBlockIsObject({ type: "insights", items: [{ label: "A", value: "1" }] }),
    true,
  )
  assert.equal(answerBlockIsObject({ type: "p", runs: [{ text: "hi" }] }), false)
  assert.equal(answerBlockIsObject({ type: "divider" }), false)
  assert.equal(answerBlockIsObject({ type: "tools", items: [{ tool: "t" }] }), false)
  assert.equal(answerBlockIsObject({ type: "context", refs: ["doc-1"] }), false)

  // Invalid inputs rejected without throwing (including prototype keys, uncoercible objects, and deeply nested kinds)
  const circularKind = []
  circularKind.push(circularKind)

  let deepInvalidKind = "scatter"
  let deepValidKind = "bar"
  for (let depth = 0; depth < 20000; depth++) {
    deepInvalidKind = [deepInvalidKind]
    deepValidKind = [deepValidKind]
  }
  assert.equal(
    validateAnswerBlocks([
      {
        type: "chart",
        title: "DeepValid",
        kind: deepValidKind,
        labels: ["A"],
        series: [{ label: "S", values: [1] }],
      },
    ]).valid,
    true,
  )

  const nullProto = Object.create(null)
  const invalidPayloads = [
    null,
    "not-an-array",
    [null],
    [{ type: "unknown" }],
    [{ type: "constructor" }],
    [{ type: "__proto__" }],
    [{ type: "toString" }],
    [{ type: "valueOf" }],
    [{ type: { toString: "x" } }],
    [{ type: nullProto }],
    [{ type: Symbol("x") }],
    [{ type: "p", runs: [] }],
    [{ type: "p", runs: [{ text: "ok" }], extra: true }],
    [{ type: "heading", level: 4, runs: [{ text: "bad level" }] }],
    [{ type: "list", items: [] }],
    [{ type: "code", text: 123 }],
    [{ type: "table", header: [], rows: [] }],
    [{ type: "options", options: [] }],
    [{ type: "insights", items: [{ label: "a", value: "b", action: { label: "x" } }] }],
    [{ type: "tools", items: [{ tool: 123 }] }],
    [{ type: "context", refs: [] }],
    [
      {
        type: "chart",
        title: "Mismatch",
        kind: "bar",
        labels: ["A", "B"],
        series: [{ label: "S", values: [1] }],
      },
    ],
    [
      {
        type: "chart",
        title: "NonFinite",
        kind: "bar",
        labels: ["A"],
        series: [{ label: "S", values: [Number.NaN] }],
      },
    ],
    [
      {
        type: "chart",
        title: "NegPie",
        kind: "pie",
        labels: ["A"],
        series: [{ label: "S", values: [-1] }],
      },
    ],
    [
      {
        type: "chart",
        title: "NegArrayPie",
        kind: ["pie"],
        labels: ["A"],
        series: [{ label: "S", values: [-1] }],
      },
    ],
    [
      {
        type: "chart",
        title: "CircularKind",
        kind: circularKind,
        labels: ["A"],
        series: [{ label: "S", values: [1] }],
      },
    ],
    [
      {
        type: "chart",
        title: "DeepInvalidKind",
        kind: deepInvalidKind,
        labels: ["A"],
        series: [{ label: "S", values: [1] }],
      },
    ],
  ]

  for (const payload of invalidPayloads) {
    const result = validateAnswerBlocks(payload)
    assert.equal(result.valid, false)
    assert.equal(result.schemaVersion, 1)
    assert.ok(result.errors.length > 0)
  }
})

test("deterministic differential corpus (1000 cases): streaming vs full parse and schema validity", () => {
  const corpus = generateDifferentialCorpus(1000)
  assert.equal(corpus.length, 1000)

  const customPolicy = (id) => id.startsWith("custom:")

  for (let idx = 0; idx < corpus.length; idx++) {
    const { name, markdown, chunkCuts } = corpus[idx]
    const codePoints = Array.from(markdown)
    const options =
      idx % 5 === 0 ? { streaming: true, acceptReference: customPolicy } : { streaming: true }
    const stream = createAnswerMarkdownStream(options)

    for (const cut of chunkCuts) {
      const prefix = codePoints.slice(0, cut).join("")
      const streamed = stream(prefix)
      const full = parseAnswerMarkdown(prefix, options)
      assert.deepEqual(streamed, full, `${name}: streaming mismatch at cut ${cut}`)
      const check = validateAnswerBlocks(streamed)
      assert.equal(check.valid, true, `${name}: invalid schema at cut ${cut}: ${JSON.stringify(check.errors)}`)
    }

    const settledOptions = idx % 5 === 0 ? { acceptReference: customPolicy } : {}
    const settledStream = createAnswerMarkdownStream(settledOptions)
    const half = codePoints.slice(0, Math.floor(codePoints.length / 2)).join("")
    settledStream(half)
    const settledFromStream = settledStream(markdown)
    const settledFull = parseAnswerMarkdown(markdown, settledOptions)
    assert.deepEqual(settledFromStream, settledFull, `${name}: settled mismatch`)
    assert.equal(validateAnswerBlocks(settledFull).valid, true)
  }
})

test("patches are minimal and old lazy snapshots survive edits, truncation and cache growth", () => {
  const stream = createAnswerMarkdownStream({ streaming: true })
  const blocks = []
  const check = (update, expected, changes) => {
    assert.deepEqual(update.patches.map(({ op, index }) => [op, index]), changes)
    assert.equal(applyAnswerBlockPatches(blocks, update.patches), blocks)
    assert.deepEqual(blocks, parseAnswerMarkdown(expected, { streaming: true }))
  }
  const first = stream.append("# One\n\nBody")
  assert.equal(first.settledCount, 1)
  check(first, "# One\n\nBody", [["append", 0], ["append", 1]])
  const second = stream.pushDelta("!\n\n# Three\n")
  check(second, "# One\n\nBody!\n\n# Three\n", [["replace", 1], ["append", 2]])
  check(stream.append(""), "# One\n\nBody!\n\n# Three\n", [])
  check(stream.diff("# One\n\nBady!\n\n# Three\n"), "# One\n\nBady!\n\n# Three\n", [["replace", 1]])
  check(stream.patch("# One\n"), "# One\n", [["truncate", 1]])
  check(stream.diff(""), "", [["truncate", 0]])
  assert.equal(stream.stats().invalidations, 3)
  assert.deepEqual(first.blocks, parseAnswerMarkdown("# One\n\nBody"))
  assert.equal(first.blocks[0], second.blocks[0])
  assert.equal(first.blocks, first.blocks)
  assert.throws(() => applyAnswerBlockPatches([], [{ op: "truncate", index: 2 }]), RangeError)
})

test("immutable views share blocks but never alias mutable results, even across mixed APIs", () => {
  const stream = createAnswerMarkdownStream({ includeRanges: true })
  const text = '# Title\n\n```chart\n{"title":"A","kind":[["pie"]],"labels":["a"],"series":[{"label":"a","values":[1]}]}\n```\n'
  const snapshot = stream.push(text)
  assert.throws(() => snapshot.pop(), TypeError)
  assert.throws(() => snapshot[1].kind[0].push("line"), TypeError)
  assert.throws(() => { snapshot[0].range.startOffset = 3 }, TypeError)
  assert.throws(() => { snapshot[0].runs[0].text = "mutated" }, TypeError)
  const mutable = stream(text)
  mutable[1].kind[0].push("line")
  mutable[0].range.startOffset = 3
  const update = stream.append("Tail")
  assert.equal(snapshot[1], update.blocks[1])
  assert.equal(update.blocks[0].range.startOffset, 0)
  assert.deepEqual(update.blocks, parseAnswerMarkdown(text + "Tail"))
  assert.deepEqual(stream.stats(), {
    chunks: 3, settledBlocks: 2, invalidations: 0, reparsedChars: text.length + 4, totalChars: text.length + 4,
  })
})

test("custom fences require own, exact tags, valid detached v1 data, and a closing delimiter", () => {
  const out = { type: "quote", runs: [{ text: "safe" }] }
  let calls = 0
  const customFences = Object.assign(Object.create({ inherited: () => out }), {
    thought(body, tag) {
      calls++
      assert.equal(body, "one\ntwo")
      assert.equal(tag, "thought")
      return out
    },
    tools() { throw new Error("built-ins always win") },
    invalid: () => ({ type: "p", runs: [] }),
    broken() { throw new Error("bad input") },
    missing: () => null,
  })
  const options = { customFences, streaming: true, includeRanges: true }
  const stream = createAnswerMarkdownStream(options)
  const open = "```thought more\r\none\r\ntwo"
  assert.equal(stream.append(open).blocks[0].type, "code")
  assert.equal(calls, 0)
  const result = stream.append("\r\n```\r\n")
  assert.deepEqual(result.blocks, [out])
  assert.equal(calls, 1)
  out.runs[0].text = "mutated"
  assert.equal(stream.append("Tail").blocks[0].runs[0].text, "safe")
  assert.equal(calls, 1)
  for (const tag of ["broken", "invalid", "inherited", "toString", "THOUGHT", "missing"]) {
    const source = "```" + tag + "\nbody\n```"
    assert.deepEqual(parseAnswerMarkdown(source, options), parseAnswerMarkdown(source))
  }
  assert.deepEqual(parseAnswerMarkdown("```TOOLS\nsearch\n```", options), [{ type: "tools", items: [{ tool: "search" }] }])
})

test("source ranges include raw lines and exclude line endings without changing schema v1", () => {
  const parts = [" # 🚀  ", "a\r\nb", "- a\r\n- b", "1. one", "> a\r\n> b", "---", "A|B\r\n--|--\r\n1|2", "```ts\r\né\r\n```", "```open\r\n東京"]
  const text = parts.join("\r\n\r\n")
  const options = { includeRanges: true, streaming: true }
  const stream = createAnswerMarkdownStream(options)
  const full = parseAnswerMarkdown(text, options)
  let offset = 0
  let line = 1
  for (const [i, part] of parts.entries()) {
    const endLine = line + part.split("\n").length - 1
    assert.deepEqual(full[i].range, { startOffset: offset, endOffset: offset + part.length, startLine: line, endLine })
    offset += part.length + 4
    line = endLine + 2
  }
  for (let i = 0; i < text.length; i++) {
    const update = stream.append(text[i]) // also splits surrogate pairs and CRLF
    const parsed = parseAnswerMarkdown(text.slice(0, i + 1), options)
    assert.deepEqual(update.blocks.map(b => b.range), parsed.map(b => b.range))
  }
  const edited = stream.diff(" " + text)
  assert.deepEqual(edited.blocks.map(b => b.range), parseAnswerMarkdown(" " + text, options).map(b => b.range))
  assert.equal(edited.patches.length, parts.length)
  assert.equal(validateAnswerBlocks(full).valid, true)
  assert.equal(JSON.stringify(full), JSON.stringify(parseAnswerMarkdown(text)))
  assert.equal("range" in parseAnswerMarkdown("text")[0], false)
})

test("every shared fixture supports delta replay with ranges across every code point", () => {
  for (const { name, streaming, markdown } of CASES) {
    const options = { streaming, includeRanges: true }
    const stream = createAnswerMarkdownStream(options)
    const blocks = []
    let prefix = ""
    for (const point of markdown) {
      prefix += point
      applyAnswerBlockPatches(blocks, stream.append(point).patches)
      const expected = parseAnswerMarkdown(prefix, options)
      assert.deepEqual(blocks, expected, name)
      assert.deepEqual(blocks.map(b => b.range), expected.map(b => b.range), name)
    }
  }
})

function checkByteStream(markdown, streaming, step, exhaustive) {
  const options = { streaming, includeRanges: true }
  const bytes = new TextEncoder().encode(markdown)
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const stream = createAnswerMarkdownStream(options)
  let prefix = ""
  const compare = (update) => {
    const expected = parseAnswerMarkdown(prefix, options)
    assert.deepEqual(update.blocks, expected)
    assert.deepEqual(update.blocks.map(b => b.range), expected.map(b => b.range))
  }
  for (let i = 0; i < bytes.length;) {
    const end = i + step()
    const delta = decoder.decode(bytes.subarray(i, end), { stream: true })
    prefix += delta
    const update = stream.append(delta)
    if (exhaustive) compare(update)
    i = end
  }
  const flush = decoder.decode()
  prefix += flush
  assert.equal(prefix, markdown)
  compare(stream.append(flush))
  return stream.stats()
}

test("every UTF-8 byte boundary in short fixtures preserves the decoded prefix", () => {
  for (const { markdown, streaming } of CASES) {
    if (markdown.length < 512) checkByteStream(markdown, streaming, () => 1, true)
  }
})

test("random UTF-8 boundaries in large active blocks preserve the AST and ranges", () => {
  let seed = 12345
  const step = () => 128 + ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 1792)
  for (const [head, part] of [
    ["", "Data 👩🏽‍💻 **東京** *cafe\u0301* `abc` \\*literal\\* [音](ref:doc-sound). "],
    ["| X | Y |\r\n| -- | -- |\r\n", "| **東京** | *cafe\u0301* 👩🏽‍💻 |\r\n"],
    ["", "- 🚀 **東京** e\u0301 with [notes](ref:doc-x)\n"], ["", "> 東京 *如意* e\u0301 🚀 `code`\r\n"],
    ["```js\r\n", "  const sample = '🚀 東京';\r\n\r\n"],
  ]) {
    for (const size of [102400, 1048576]) {
      const text = head + part.repeat(Math.ceil(size / Buffer.byteLength(part)))
      const stats = checkByteStream(text, size === 1048576, step, false)
      assert.ok(stats.reparsedChars < text.length * 2, JSON.stringify(stats))
    }
  }
})

test("large active snapshots deeply freeze and share only stable data", () => {
  for (const [input, next, field] of [
    ["word **bold** ".repeat(80), "text", "runs"],
    ["- item\n".repeat(120), "- another", "items"],
    ["A|B\n--|--\n" + "one|two\n".repeat(120), "three|four", "rows"],
  ]) {
    const stream = createAnswerMarkdownStream({ streaming: true })
    const first = stream.push(input)[0]
    const second = stream.append(next).blocks[0]
    assert.equal(first[field][0], second[field][0])
    assert.ok(Object.isFrozen(first[field]))
    assert.ok(Object.isFrozen(first[field][0]))
    assert.throws(() => first[field].push(null), TypeError)
    assert.deepEqual(first, parseAnswerMarkdown(input, { streaming: true })[0])
    const copy = stream(input + next)
    copy[0][field].pop()
    assert.deepEqual(stream.append("").blocks[0], second)
  }
})

test("active checkpoints preserve early snapshots, exact edits, ranges and closure", () => {
  for (const [head, part, end] of [
    ["", "plain \u0301 🚀 ", "*italic* and [a](ref:doc-x)"],
    ["", "word **bold** text `code` ", "**open*"],
    ["", "abc **hi** ", "(`code`]()**中***ok**"],
    ["", "> 中文 `x` and **y**\r\n", "> *note"],
    ["", "- *data\r\n", "- **note"],
    ["A|B\n--|--\n", "x|*data\r\n", "last|**note"],
    ["```ts\r\n", "text\r\n\n", "  data\r\n```"],
  ]) {
    for (const streaming of [false, true]) {
      const options = { streaming, includeRanges: true }
      const stream = createAnswerMarkdownStream(options)
      const start = "# Hello\n\n" + head + part.repeat(80)
      const old = stream.append(start)
      let text = start
      for (const char of end + "\r\n\r\n# Done\n") {
        text += char
        const result = stream.append(char)
        const expected = parseAnswerMarkdown(text, options)
        assert.deepEqual(result.blocks, expected)
        assert.deepEqual(result.blocks.map(b => b.range), expected.map(b => b.range))
        assert.deepEqual(stream.append("").patches, [])
      }
      assert.deepEqual(old.blocks, parseAnswerMarkdown(start, options))
      const edit = start.replace("Hello", "World")
      assert.deepEqual(stream.diff(edit).blocks, parseAnswerMarkdown(edit, options))
      assert.deepEqual(stream.append(end).blocks, parseAnswerMarkdown(edit + end, options))
    }
  }
})

test("1 MiB+ report: patch-only work stays proportional to bounded active sections", () => {
  const stream = createAnswerMarkdownStream({ streaming: true })
  const blocks = []
  const section = `# Résumé 🚀\n\n${"data ".repeat(40)}**東京**\n\n`
  const report = section.repeat(5000)
  assert.ok(report.length >= 1024 * 1024)
  for (let i = 0; i < report.length; i += 1024) {
    applyAnswerBlockPatches(blocks, stream.append(report.slice(i, i + 1024)).patches)
  }
  assert.equal(blocks.length, 10000)
  assert.deepEqual(blocks, parseAnswerMarkdown(report))
  assert.equal(stream.stats().settledBlocks, 10000)
  assert.ok(stream.stats().reparsedChars < report.length * 1.25)
  const midpoint = report.indexOf("data", Math.floor(report.length / 2))
  const edited = report.slice(0, midpoint) + "D" + report.slice(midpoint + 1)
  const update = stream.diff(edited)
  assert.equal(update.patches.length, 1)
  assert.equal(stream.stats().invalidations, 1)
  assert.deepEqual(applyAnswerBlockPatches(blocks, update.patches), parseAnswerMarkdown(edited))
})

test("long delimiter runs and nested link failures remain bounded", () => {
  for (const char of ["*", "[", "`", "|", "[x](", "[[](", "\\"]) {
    const text = "start " + char.repeat(50000) + "!"
    for (const streaming of [true, false]) {
      const parsed = parseAnswerMarkdown(text, { streaming })
      assert.equal(parsed[0].type, "p")
      assert.equal(parsed.length, 1)
      assert.ok(validateAnswerBlocks(parsed).valid)
    }
  }
  for (const opener of ["#", "-", "1."]) {
    const malformed = opener + " ".repeat(50000) + "x\ry"
    assert.equal(parseAnswerMarkdown(malformed)[0].type, "p")
  }
  const nested = "[".repeat(50000) + "label](ref:doc-one)"
  assert.deepEqual(parseAnswerMarkdown(nested)[0].runs, [{ text: "[".repeat(49999) + "label", ref: "doc-one" }])
})

test("1,000 sequential streams start empty and discard their caches on reset", () => {
  for (let i = 0; i < 1000; i++) {
    const stream = createAnswerMarkdownStream()
    assert.equal(stream.stats().chunks, 0)
    const text = `# Session ${i}\n\n` + "unique ".repeat(100) + "\n\n"
    assert.deepEqual(stream.append(text).blocks, parseAnswerMarkdown(text))
    assert.deepEqual(stream.diff("").blocks, [])
    assert.equal(stream.stats().totalChars, 0)
    assert.equal(stream.stats().settledBlocks, 0)
  }
})

test("recursive stream updates cannot corrupt custom fence patches or reference policy state", () => {
  const fence = "```x\ntest\n```\n"
  const stream = createAnswerMarkdownStream({
    customFences: {
      x: () => {
        stream.append("inner\n\n")
        return { type: "divider" }
      },
    },
  })
  const update = stream.diff(fence)
  const fallback = parseAnswerMarkdown(fence)
  assert.deepEqual(applyAnswerBlockPatches([], update.patches), fallback)
  assert.equal(stream.stats().chunks, 1)
  assert.deepEqual(stream.push(fence), fallback)

  const other = createAnswerMarkdownStream()
  const policy = createAnswerMarkdownStream({
    acceptReference: () => {
      other.append("ok\n\n") // Independent streams are allowed.
      policy("inner\n\n")
      return true
    },
  })
  const first = policy.push("# Kept\n")
  const before = policy.stats()
  assert.throws(() => policy.patch("```context\ndoc-test\n```\n"), /recursively/)
  assert.deepEqual(policy.stats(), before)
  assert.equal(other.stats().chunks, 1)
  assert.deepEqual(policy.pushDelta("after").blocks, [...first, ...parseAnswerMarkdown("after")])
})
