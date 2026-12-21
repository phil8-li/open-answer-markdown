import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  ANSWER_BLOCK_SCHEMA_VERSION,
  answerBlockIsObject,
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
  assert.equal(CASES.length, 122)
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

test("deterministic differential corpus (250 cases): streaming vs full parse and schema validity", () => {
  const corpus = generateDifferentialCorpus(250)
  assert.equal(corpus.length, 250)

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
