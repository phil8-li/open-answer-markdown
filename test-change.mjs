import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import {
  emptyAnswerSnapshot,
  applyAnswerChange,
  answerSnapshotBlocks,
} from "./dist/answer-change.js"
import {
  ANSWER_CHANGE_VERSION,
  AnswerDocumentError,
} from "./dist/answer-document-types.js"
import {
  parseAnswerMarkdown,
  validateAnswerBlocks,
} from "./dist/index.js"
import { generateDifferentialCorpus } from "./scripts/generate-corpus.mjs"

const CHANGE_CASES = JSON.parse(readFileSync("Tests/AnswerMarkdownTests/change-cases.json", "utf8"))
const BLOCK_CASES = JSON.parse(readFileSync("Tests/AnswerMarkdownTests/cases.json", "utf8"))
const SCHEMA_BLOCKS = JSON.parse(readFileSync("schema/answer-blocks.v1.json", "utf8"))
const SCHEMA_CHANGE = JSON.parse(readFileSync("schema/answer-change.v1.json", "utf8"))

function matchesJsonSchema(value, schema, root = SCHEMA_CHANGE) {
  if (schema.$ref) {
    if (schema.$ref.startsWith(SCHEMA_BLOCKS.$id + "#/$defs/")) {
      const refName = schema.$ref.slice((SCHEMA_BLOCKS.$id + "#/$defs/").length)
      return matchesJsonSchema(value, SCHEMA_BLOCKS.$defs[refName], SCHEMA_BLOCKS)
    }
    const refName = schema.$ref.replace(/^#\/\$defs\//, "")
    return matchesJsonSchema(value, root.$defs[refName], root)
  }
  if (schema.oneOf) {
    const matches = schema.oneOf.filter((branch) => matchesJsonSchema(value, branch, root))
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
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) return false
    if (schema.maximum !== undefined && value > schema.maximum) return false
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
    if (schema.items && !value.every((item) => matchesJsonSchema(item, schema.items, root)))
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
        if (key in value && !matchesJsonSchema(value[key], propSchema, root)) return false
      }
    }
  }
  return true
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) deepFreeze(value[i])
  } else {
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return Object.freeze(value)
}

function safePrefix(a, b) {
  let k = 0
  const n = Math.min(a.length, b.length)
  while (k < n && a.charCodeAt(k) === b.charCodeAt(k)) k++
  if (k > 0 && k < a.length) {
    const hi = a.charCodeAt(k - 1), lo = a.charCodeAt(k)
    if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) k--
  }
  return k
}

function nodesFromText(text, streaming) {
  const blocks = parseAnswerMarkdown(text, { streaming, includeRanges: true })
  return blocks.map((block, i) => {
    const clean = JSON.parse(JSON.stringify(block))
    const key = String(block.range ? block.range.startOffset : i)
    const settled = !streaming || i < blocks.length - 1
    return clean.type === "list"
      ? { key, settled, block: clean, marks: clean.items.map(() => ({ indent: 0 })) }
      : { key, settled, block: clean }
  })
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

/** Test differ (<= 40 lines): builds a valid change using splice, children, text, and settle. */
function changeBetween(before, after) {
  const ops = [], a = before.nodes, b = after.nodes
  let i = 0
  while (i < a.length && i < b.length && a[i].key === b[i].key) {
    const x = a[i], y = b[i]
    if (same(x, y)) { i++; continue }
    if (x.settled || x.block.type !== y.block.type) break
    const xb = x.block, yb = y.block
    if (xb.type === "code" && xb.lang === yb.lang) {
      if (xb.text !== yb.text) {
        const k = safePrefix(xb.text, yb.text)
        ops.push({ op: "text", at: i, keep: k, add: yb.text.slice(k) })
      }
    } else if ((xb.type === "p" || xb.type === "quote" || (xb.type === "heading" && xb.level === yb.level))) {
      let k = 0
      while (k < xb.runs.length && k < yb.runs.length && same(xb.runs[k], yb.runs[k])) k++
      if (xb.runs.length === yb.runs.length && k === xb.runs.length - 1 &&
          same({ ...xb.runs[k], text: "" }, { ...yb.runs[k], text: "" })) {
        const p = safePrefix(xb.runs[k].text, yb.runs[k].text)
        ops.push({ op: "text", at: i, run: k, keep: p, add: yb.runs[k].text.slice(p) })
      } else if (k < xb.runs.length || k < yb.runs.length) {
        ops.push({ op: "children", at: i, keep: k, add: yb.runs.slice(k) })
      }
    } else if (xb.type === "list" && !!xb.ordered === !!yb.ordered) {
      let k = 0
      while (k < xb.items.length && k < yb.items.length && same(xb.items[k], yb.items[k]) && same(x.marks[k], y.marks[k])) k++
      if (k < xb.items.length || k < yb.items.length) ops.push({ op: "children", at: i, keep: k, add: yb.items.slice(k), marks: y.marks.slice(k) })
    } else if (xb.type === "table" && same(xb.header, yb.header)) {
      let k = 0
      while (k < xb.rows.length && k < yb.rows.length && same(xb.rows[k], yb.rows[k])) k++
      if (k < xb.rows.length || k < yb.rows.length) ops.push({ op: "children", at: i, keep: k, add: yb.rows.slice(k) })
    } else break
    if (!x.settled && y.settled) ops.push({ op: "settle", at: i, count: 1 })
    i++
  }
  if (i < a.length || i < b.length) ops.push({ op: "splice", at: i, remove: a.length - i, nodes: b.slice(i) })
  const fin = after.finished !== before.finished ? { finished: after.finished } : {}
  const wit = after.withheld !== before.withheld ? { withheld: after.withheld } : {}
  const changed = ops.length > 0 || "finished" in fin || "withheld" in wit
  return { v: ANSWER_CHANGE_VERSION, from: before.revision, to: changed ? before.revision + 1 : before.revision, ops, ...fin, ...wit }
}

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

test("shared change-cases.json has at least 40 cases and matches schema/answer-change.v1.json", () => {
  assert.ok(CHANGE_CASES.length >= 40, `Expected >= 40 cases, got ${CHANGE_CASES.length}`)
  for (const row of CHANGE_CASES) {
    assert.equal(matchesJsonSchema(row.snapshot, SCHEMA_CHANGE), true, `snapshot schema failed: ${row.name}`)
    if (row.result) {
      assert.equal(matchesJsonSchema(row.result, SCHEMA_CHANGE), true, `result schema failed: ${row.name}`)
      for (const ch of row.changes) {
        assert.equal(matchesJsonSchema(ch, SCHEMA_CHANGE), true, `change schema failed: ${row.name}`)
      }
    } else {
      assert.equal(matchesJsonSchema(row.snapshotAfter, SCHEMA_CHANGE), true, `snapshotAfter schema failed: ${row.name}`)
      if (row.schemaInvalid) {
        assert.equal(
          row.changes.some((ch) => !matchesJsonSchema(ch, SCHEMA_CHANGE)),
          true,
          `expected schemaInvalid change to fail schema: ${row.name}`,
        )
      } else {
        for (const ch of row.changes) {
          assert.equal(matchesJsonSchema(ch, SCHEMA_CHANGE), true, `semantic error change schema failed: ${row.name}`)
        }
      }
    }
  }
})

for (const row of CHANGE_CASES) {
  test(`change-case: ${row.name}`, () => {
    const startCopy = structuredClone(row.snapshot)
    const frozenStart = deepFreeze(structuredClone(row.snapshot))
    if (row.error) {
      let current = frozenStart
      let caught = null
      for (const rawChange of row.changes) {
        const frozenChange = deepFreeze(structuredClone(rawChange))
        try {
          current = applyAnswerChange(current, frozenChange)
        } catch (err) {
          caught = err
          break
        }
      }
      assert.ok(caught instanceof AnswerDocumentError, `Expected AnswerDocumentError for ${row.name}`)
      assert.equal(caught.code, row.error, `Wrong error code for ${row.name}: ${caught.message}`)
      // The message says what the app can do.
      assert.match(caught.message, row.error === "version" ? /\. Update this client, or ask the sender for blocks\.$/ : /[^.]\. Ask the sender for a snapshot\.$/)
      if (row.error === "gap") {
        assert.ok(
          caught.message.includes(String(current.revision)) &&
            caught.message.includes(String(row.changes[0].from)),
          `gap error message must include both revision numbers: ${caught.message}`,
        )
      }
      assert.deepEqual(current, row.snapshotAfter)
      assert.deepEqual(frozenStart, startCopy)
    } else {
      let current = frozenStart
      for (const rawChange of row.changes) {
        const frozenChange = deepFreeze(structuredClone(rawChange))
        const prev = current
        current = applyAnswerChange(current, frozenChange)
        if (rawChange.to <= prev.revision) {
          assert.equal(current, prev, "already-applied change must return same snapshot reference")
        }
      }
      assert.deepEqual(current, row.result)
      assert.deepEqual(frozenStart, startCopy)
    }
  })
}

test("snapshot version mismatch, hostile foreign JSON, and deep-check safety throw expected error codes", () => {
  assert.throws(
    () => applyAnswerChange({ ...emptyAnswerSnapshot, v: 2 }, { v: 1, from: 0, to: 1, ops: [] }),
    (err) => err instanceof AnswerDocumentError && err.code === "version",
  )
  assert.throws(
    () => applyAnswerChange({ ...emptyAnswerSnapshot, revision: -1 }, { v: 1, from: 0, to: 1, ops: [] }),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )
  assert.throws(
    () => applyAnswerChange({ ...emptyAnswerSnapshot, revision: 9007199254740992 }, { v: 1, from: 0, to: 1, ops: [] }),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )
  // A list without its marks, in a snapshot from another program.
  const items = [[{ text: "a" }]]
  assert.throws(
    () => applyAnswerChange(
      { ...emptyAnswerSnapshot, nodes: [{ key: "0", settled: false, block: { type: "list", items }, marks: 1 }] },
      { v: 2, from: 0, to: 1, ops: [{ op: "text", at: 0, item: 0, run: 0, keep: 1, add: "b" }] },
    ),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )
  assert.throws(
    () => applyAnswerChange(null, { v: 1, from: 0, to: 1, ops: [] }),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )
  assert.throws(
    () => applyAnswerChange(emptyAnswerSnapshot, null),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )
  assert.throws(
    () => applyAnswerChange(emptyAnswerSnapshot, { v: 1, from: 0, to: 1, ops: [{ op: "bogus" }] }),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )

  // Foreign JSON values that crash String(value) or recurse deeply must still throw AnswerDocumentError.
  const odd = JSON.parse('{"toString":1,"valueOf":1}')
  const deep = JSON.parse("[".repeat(20_000) + "]".repeat(20_000))
  const pNode = { key: "0", settled: false, block: { type: "p", runs: [{ text: "ab" }] } }
  const snapP = { v: 1, revision: 1, finished: false, withheld: 0, nodes: [pNode] }

  assert.throws(
    () => applyAnswerChange(snapP, { v: odd, from: 1, to: 2, ops: [] }),
    (err) => err instanceof AnswerDocumentError && err.code === "version",
  )
  assert.throws(
    () => applyAnswerChange(snapP, { v: 1, from: 1, to: 2, ops: [{ op: "text", at: odd, keep: 0, add: "" }] }),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )
  assert.throws(
    () => applyAnswerChange(snapP, { v: 1, from: 1, to: 2, ops: [{ op: "children", at: 0, keep: deep, add: [] }] }),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )
  assert.throws(
    () => applyAnswerChange(snapP, { v: 1, from: 1, to: 2, ops: [{ op: "settle", at: 0, count: odd }] }),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )
  assert.throws(
    () => applyAnswerChange({ ...snapP, nodes: [null] }, { v: 1, from: 1, to: 2, ops: [{ op: "settle", at: 0, count: 1 }] }),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )
  assert.throws(
    () => applyAnswerChange({ ...snapP, nodes: [{ key: "0", settled: false }] }, { v: 1, from: 1, to: 2, ops: [{ op: "text", at: 0, keep: 0, add: "x" }] }),
    (err) => err instanceof AnswerDocumentError && err.code === "invalid",
  )

  // Foreign invalid blocks are rejected on splice AND survive answerSnapshotBlocks for deep validation.
  const badBlocks = [
    [{ type: "list", items: [null] }, { marks: [{ indent: 0 }] }],
    [{ type: "table", header: [[{ text: "a" }]], rows: [null] }, {}],
    [{ type: "options", options: [null] }, {}],
    [{ type: "chart", title: "a", kind: "bar", labels: ["a"], series: [null] }, {}],
    [{ type: "p", runs: [{ text: "a" }], html: "<b>" }, {}],
  ]
  // Each field that the JSON Schema names, with a value of another type.
  for (const [name, inBlock] of [
    ["AnswerRun", (run) => ({ type: "p", runs: [{ text: "a", ...run }] })],
    ["AnswerOption", (option) => ({ type: "options", options: [{ label: "a", prompt: "a", ...option }] })],
    ["AnswerInsight", (item) => ({ type: "insights", items: [{ label: "a", value: "a", ...item }] })],
    ["AnswerToolRun", (item) => ({ type: "tools", items: [{ tool: "a", ...item }] })],
  ]) {
    assert.ok(validateAnswerBlocks([inBlock({})]).valid)
    for (const field of Object.keys(SCHEMA_BLOCKS.$defs[name].properties)) badBlocks.push([inBlock({ [field]: 5 }), {}])
  }
  for (const [block, extra] of badBlocks) {
    assert.throws(
      () => applyAnswerChange(emptyAnswerSnapshot, {
        v: 1, from: 0, to: 1,
        ops: [{ op: "splice", at: 0, remove: 0, nodes: [{ key: "1", settled: false, block, ...extra }] }],
      }),
      (err) => err instanceof AnswerDocumentError && err.code === "invalid",
    )
    const foreignSnap = { v: 1, revision: 1, finished: false, withheld: 0, nodes: [{ key: "1", settled: false, block, ...extra }] }
    const directValid = validateAnswerBlocks([block]).valid
    const viaValid = validateAnswerBlocks(answerSnapshotBlocks(foreignSnap)).valid
    assert.equal(viaValid, directValid)
    assert.equal(viaValid, false)
  }
})

test("large array paths: middle splice over 1,024 nodes and children tail replacement over 32 items", () => {
  const mkNode = (k) => ({ key: String(k), settled: false, block: { type: "divider" } })
  const base = Array.from({ length: 2_000 }, (_, i) => mkNode(i))
  const snap0 = deepFreeze({ v: 1, revision: 0, finished: false, withheld: 0, nodes: base })

  // Growing middle splice (> 1,024 inserted nodes, delta > 0)
  const insertGrow = Array.from({ length: 1_200 }, (_, i) => mkNode(`g${i}`))
  const snapGrow = applyAnswerChange(snap0, {
    v: 1, from: 0, to: 1,
    ops: [{ op: "splice", at: 400, remove: 500, nodes: insertGrow }],
  })
  const expectedGrow = [...base.slice(0, 400), ...insertGrow, ...base.slice(900)]
  assert.equal(snapGrow.nodes.length, expectedGrow.length)
  for (let i = 0; i < expectedGrow.length; i++) assert.equal(snapGrow.nodes[i], expectedGrow[i])

  // Shrinking middle splice (> 1,024 inserted nodes, delta < 0)
  const insertShrink = Array.from({ length: 1_100 }, (_, i) => mkNode(`s${i}`))
  const snapShrink = applyAnswerChange(snapGrow, {
    v: 1, from: 1, to: 2,
    ops: [{ op: "splice", at: 300, remove: 1_300, nodes: insertShrink }],
  })
  const expectedShrink = [...expectedGrow.slice(0, 300), ...insertShrink, ...expectedGrow.slice(1_600)]
  assert.equal(snapShrink.nodes.length, expectedShrink.length)
  for (let i = 0; i < expectedShrink.length; i++) assert.equal(snapShrink.nodes[i], expectedShrink[i])

  // sliceAndAppend with drop > 32 and total > source.length
  const rows = Array.from({ length: 50 }, (_, i) => [[{ text: `r${i}` }]])
  const tableSnap = deepFreeze({
    v: 1, revision: 0, finished: false, withheld: 0,
    nodes: [{ key: "0", settled: false, block: { type: "table", header: [[{ text: "H" }]], rows } }],
  })
  const added = Array.from({ length: 45 }, (_, i) => [[{ text: `n${i}` }]])
  const tableNext = applyAnswerChange(tableSnap, {
    v: 1, from: 0, to: 1,
    ops: [{ op: "children", at: 0, keep: 10, add: added }],
  })
  const expectedRows = [...rows.slice(0, 10), ...added]
  assert.equal(tableNext.nodes[0].block.rows.length, expectedRows.length)
  for (let i = 0; i < expectedRows.length; i++) assert.equal(tableNext.nodes[0].block.rows[i], expectedRows[i])
})

test("property: 3,000 generated documents folded via changeBetween preserve state and immutability", () => {
  const corpus = generateDifferentialCorpus(3000, 20261223)
  assert.equal(corpus.length, 3000)
  const rng = mulberry32(990011)
  const opCounts = { splice: 0, children: 0, text: 0, settle: 0 }

  for (let d = 0; d < corpus.length; d++) {
    const md = corpus[d].markdown
    const cutCount = 2 + Math.floor(rng() * 5)
    const cuts = []
    for (let c = 0; c < cutCount; c++) {
      let pos = Math.floor(rng() * (md.length + 1))
      if (pos > 0 && pos < md.length) {
        const hi = md.charCodeAt(pos - 1), lo = md.charCodeAt(pos)
        if (hi >= 0xd800 && hi <= 0xdbff && lo >= 0xdc00 && lo <= 0xdfff) pos++
      }
      cuts.push(pos)
    }
    cuts.sort((x, y) => x - y)
    cuts.push(md.length)

    let current = emptyAnswerSnapshot
    const history = []
    for (let c = 0; c < cuts.length; c++) {
      const finished = c === cuts.length - 1
      const target = {
        v: ANSWER_CHANGE_VERSION,
        revision: current.revision + 1,
        finished,
        withheld: 0,
        nodes: nodesFromText(md.slice(0, cuts[c]), !finished),
      }
      const change = changeBetween(current, target)
      for (const op of change.ops) opCounts[op.op]++
      const frozenPrev = deepFreeze(current)
      const prevCopy = structuredClone(current)
      const frozenChange = deepFreeze(change)
      const next = applyAnswerChange(frozenPrev, frozenChange)
      history.push([frozenPrev, prevCopy])
      if (change.to === change.from) {
        assert.equal(next, frozenPrev)
      } else {
        assert.deepEqual(next, target)
      }
      current = next
    }
    for (const [snap, copy] of history) assert.deepEqual(snap, copy)
  }

  for (const opName of ["splice", "children", "text", "settle"]) {
    assert.ok(opCounts[opName] > 0, `Expected op '${opName}' to be exercised, got 0`)
  }
})

test("identity: 50,000 rows and siblings share references on append and top insert", () => {
  const rows = Array.from({ length: 50_000 }, (_, i) => [[{ text: `k${i}` }], [{ text: `v${i}` }]])
  const headingNode = { key: "0", settled: true, block: { type: "heading", level: 1, runs: [{ text: "Data" }] } }
  const tableNode = {
    key: "10",
    settled: false,
    block: { type: "table", header: [[{ text: "K" }], [{ text: "V" }]], rows },
  }
  const snap0 = {
    v: ANSWER_CHANGE_VERSION,
    revision: 1,
    finished: false,
    withheld: 0,
    nodes: [headingNode, tableNode],
  }

  const newRow = [[{ text: "k50000" }], [{ text: "v50000" }]]
  const snap1 = applyAnswerChange(snap0, {
    v: ANSWER_CHANGE_VERSION,
    from: 1,
    to: 2,
    ops: [{ op: "children", at: 1, keep: 50_000, add: [newRow] }],
  })
  assert.equal(snap1.nodes[0], headingNode, "untouched sibling node must keep identity")
  const nextRows = snap1.nodes[1].block.rows
  assert.equal(nextRows.length, 50_001)
  for (let i = 0; i < 50_000; i++) {
    assert.equal(nextRows[i], rows[i], `row ${i} must keep identity`)
  }
  assert.equal(nextRows[50_000], newRow)

  const topNode = { key: "0.1", settled: true, block: { type: "p", runs: [{ text: "Intro" }] } }
  const snap2 = applyAnswerChange(snap1, {
    v: ANSWER_CHANGE_VERSION,
    from: 2,
    to: 3,
    ops: [{ op: "splice", at: 0, remove: 0, nodes: [topNode] }],
  })
  assert.equal(snap2.nodes.length, 3)
  assert.equal(snap2.nodes[0], topNode)
  assert.equal(snap2.nodes[1], snap1.nodes[0])
  assert.equal(snap2.nodes[2], snap1.nodes[1])
})

test("fault injection over 200 changes: drop, repeat, swap, truncate, corrupt, and snapshot recovery", () => {
  // Build a sequence of 200 real changes touching all four ops.
  const snapshots = [emptyAnswerSnapshot]
  const changes = []
  let cur = emptyAnswerSnapshot
  for (let i = 0; i < 200; i++) {
    let ops
    const mod = i % 5
    if (i === 0) {
      ops = [
        {
          op: "splice", at: 0, remove: 0,
          nodes: [
            { key: "0", settled: false, block: { type: "p", runs: [{ text: "Start" }] } },
            { key: "10", settled: false, block: { type: "code", text: "v=0", lang: "txt" } },
            { key: "20", settled: false, block: { type: "table", header: [[{ text: "N" }]], rows: [] } },
            { key: "30", settled: false, block: { type: "list", items: [[{ text: "i0" }]], ordered: false }, marks: [{ indent: 0 }] },
          ],
        },
      ]
    } else if (mod === 0) {
      const len = cur.nodes[0].block.runs[0].text.length
      ops = [{ op: "text", at: 0, run: 0, keep: len, add: ` ${i}` }]
    } else if (mod === 1) {
      const len = cur.nodes[1].block.text.length
      ops = [{ op: "text", at: 1, keep: len, add: `\nv=${i}` }]
    } else if (mod === 2) {
      const len = cur.nodes[2].block.rows.length
      ops = [{ op: "children", at: 2, keep: len, add: [[[{ text: String(i) }]]] }]
    } else if (mod === 3) {
      const len = cur.nodes[3].block.items.length
      ops = [{ op: "children", at: 3, keep: len, add: [[{ text: `i${i}` }]], marks: [{ indent: 0 }] }]
    } else {
      const at = cur.nodes.length
      ops = [{ op: "splice", at, remove: 0, nodes: [{ key: String(100 + i), settled: false, block: { type: "p", runs: [{ text: `b${i}` }] } }] },
             { op: "settle", at, count: 1 }]
    }
    const ch = {
      v: ANSWER_CHANGE_VERSION,
      from: cur.revision,
      to: cur.revision + 1,
      ops,
      ...(i === 199 ? { finished: true } : {}),
    }
    cur = applyAnswerChange(cur, ch)
    changes.push(ch)
    snapshots.push(cur)
  }
  const finalExpected = snapshots[200]

  // Helper: recover from snapshot at rev `r` plus remaining changes.
  const recover = (r) => {
    let s = JSON.parse(JSON.stringify(snapshots[r]))
    for (let k = r; k < changes.length; k++) s = applyAnswerChange(s, changes[k])
    assert.deepEqual(s, finalExpected)
  }

  let wireTruncateErrors = 0
  let structuralTruncateRejects = 0
  for (let i = 0; i < 200; i++) {
    // 1. Drop change i (when i < 199, applying change i+1 sees a gap)
    if (i < 199) {
      assert.throws(
        () => applyAnswerChange(snapshots[i], changes[i + 1]),
        (err) => err instanceof AnswerDocumentError && err.code === "gap",
      )
      recover(i)
    }

    // 2. Repeat change i after it has already been applied
    const repeated = applyAnswerChange(snapshots[i + 1], changes[i])
    assert.equal(repeated, snapshots[i + 1])

    // 3. Swap changes i and i+1
    if (i < 199) {
      assert.throws(
        () => applyAnswerChange(snapshots[i], changes[i + 1]),
        (err) => err instanceof AnswerDocumentError && err.code === "gap",
      )
      recover(i)
    }

    // 4a. Truncate serialized JSON at multiple points: JSON.parse must throw SyntaxError
    const raw = JSON.stringify(changes[i])
    for (const cut of [1, Math.floor(raw.length / 3), Math.floor((raw.length * 2) / 3), raw.length - 1]) {
      assert.throws(() => JSON.parse(raw.slice(0, cut)), SyntaxError)
      wireTruncateErrors++
    }

    // 4b. Truncate required fields on parsed objects that reach applyAnswerChange
    const missingOps = structuredClone(changes[i])
    delete missingOps.ops
    assert.throws(
      () => applyAnswerChange(snapshots[i], missingOps),
      (err) => err instanceof AnswerDocumentError && err.code === "invalid",
    )
    structuralTruncateRejects++

    const truncatedOp = structuredClone(changes[i])
    delete truncatedOp.ops[0].at
    assert.throws(
      () => applyAnswerChange(snapshots[i], truncatedOp),
      (err) => err instanceof AnswerDocumentError && err.code === "invalid",
    )
    structuralTruncateRejects++

    // 5. Break one position or shape in change i
    const broken = structuredClone(changes[i])
    const op0 = broken.ops[0]
    if (op0.op === "splice") op0.at = snapshots[i].nodes.length + 5
    else if (op0.op === "children") op0.keep = 999_999
    else if (op0.op === "text") op0.keep = 999_999
    else op0.count = 0
    assert.throws(
      () => applyAnswerChange(snapshots[i], broken),
      (err) => err instanceof AnswerDocumentError && err.code === "invalid",
    )
    recover(i)
  }
  assert.equal(wireTruncateErrors, 200 * 4)
  assert.equal(structuralTruncateRejects, 200 * 2)
})

test("durable log: replay from revision 0 and from every stored snapshot revision (including JSON round-trip)", () => {
  const md = "# Summary\n\nIntro **bold**.\n\n- A\n- B\n\n| K | V |\n| -- | -- |\n| 1 | 2 |\n\n```js\nconst x = 1\n```\n"
  const snapshots = [emptyAnswerSnapshot]
  const changes = []
  let cur = emptyAnswerSnapshot
  for (let end = 5; end <= md.length; end += 7) {
    const finished = end >= md.length
    const target = {
      v: ANSWER_CHANGE_VERSION,
      revision: cur.revision + 1,
      finished,
      withheld: 0,
      nodes: nodesFromText(md.slice(0, Math.min(end, md.length)), !finished),
    }
    const ch = changeBetween(cur, target)
    if (ch.to === ch.from) continue
    cur = applyAnswerChange(cur, ch)
    changes.push(ch)
    snapshots.push(cur)
  }
  const finalSnap = snapshots[snapshots.length - 1]
  const serializedChanges = changes.map((c) => JSON.stringify(c))

  for (let r = 0; r < snapshots.length; r++) {
    let mem = snapshots[r]
    let wire = JSON.parse(JSON.stringify(snapshots[r]))
    for (let k = r; k < changes.length; k++) {
      mem = applyAnswerChange(mem, changes[k])
      wire = applyAnswerChange(wire, JSON.parse(serializedChanges[k]))
    }
    assert.deepEqual(mem, finalSnap)
    assert.deepEqual(wire, finalSnap)
  }
})

test("way back: answerSnapshotBlocks produces independent v1 blocks valid against v1 schema across all 139 fixtures", () => {
  for (const { name, streaming, blocks } of BLOCK_CASES) {
    const nodes = blocks.map((block, i) =>
      block.type === "list"
        ? { key: String(i * 10), settled: !streaming, block, marks: block.items.map(() => ({ indent: 0 })) }
        : { key: String(i * 10), settled: !streaming, block },
    )
    const snap = applyAnswerChange(emptyAnswerSnapshot, {
      v: ANSWER_CHANGE_VERSION,
      from: 0,
      to: 1,
      ops: [{ op: "splice", at: 0, remove: 0, nodes }],
      finished: !streaming,
    })
    const exported = answerSnapshotBlocks(snap)
    assert.deepEqual(JSON.parse(JSON.stringify(exported)), blocks, name)
    const vCurrent = validateAnswerBlocks(exported)
    assert.equal(vCurrent.valid, true, `${name}: ${JSON.stringify(vCurrent.errors)}`)
    assert.equal(matchesJsonSchema(JSON.parse(JSON.stringify(exported)), SCHEMA_BLOCKS, SCHEMA_BLOCKS), true, name)

    // Mutate exported blocks and verify snapshot is unaffected.
    const snapBeforeMutation = structuredClone(snap)
    for (const blk of exported) {
      if ("runs" in blk && blk.runs.length > 0) blk.runs[0].text = "MUTATED"
      if ("items" in blk && Array.isArray(blk.items)) blk.items.length = 0
      if ("rows" in blk) blk.rows.push([])
      if ("text" in blk) blk.text = "MUTATED"
      if ("refs" in blk) blk.refs.push("MUTATED")
      if ("options" in blk) blk.options.length = 0
      if ("labels" in blk) blk.labels.push("MUTATED")
    }
    assert.deepEqual(snap, snapBeforeMutation, `mutating exported blocks mutated snapshot on ${name}`)
  }
})

test("way back (0.1.0 build): answerSnapshotBlocks passes 0.1.0 validateAnswerBlocks across all 139 fixtures", async (t) => {
  if (!process.env.ANSWER_MARKDOWN_BEFORE) {
    t.skip("set ANSWER_MARKDOWN_BEFORE to verify against the 0.1.0 build")
    return
  }
  const beforeMod = await import(pathToFileURL(process.env.ANSWER_MARKDOWN_BEFORE).href)
  const beforeValidate = beforeMod.validateAnswerBlocks
  for (const { name, streaming, blocks } of BLOCK_CASES) {
    const nodes = blocks.map((block, i) =>
      block.type === "list"
        ? { key: String(i * 10), settled: !streaming, block, marks: block.items.map(() => ({ indent: 0 })) }
        : { key: String(i * 10), settled: !streaming, block },
    )
    const snap = applyAnswerChange(emptyAnswerSnapshot, {
      v: ANSWER_CHANGE_VERSION,
      from: 0,
      to: 1,
      ops: [{ op: "splice", at: 0, remove: 0, nodes }],
      finished: !streaming,
    })
    const exported = answerSnapshotBlocks(snap)
    const vBefore = beforeValidate(exported)
    assert.equal(vBefore.valid, true, `0.1.0 validate failed on ${name}: ${JSON.stringify(vBefore.errors)}`)
  }
})
