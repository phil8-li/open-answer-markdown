import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  ANSWER_CHANGE_VERSION,
  AnswerDocumentError,
  applyAnswerChange,
  createAnswerDocument,
  emptyAnswerSnapshot,
  parseAnswerDocument,
} from "./dist/index.js"

const HERE = dirname(fileURLToPath(import.meta.url))
const plain = (value) => JSON.parse(JSON.stringify(value))

function loadCases() {
  const candidates = [
    process.env.ANSWER_CHANGE_V2_CASES,
    join(HERE, "change-v2-cases.json"),
    join(HERE, "Tests", "AnswerMarkdownTests", "change-v2-cases.json"),
    join(process.cwd(), "Tests", "AnswerMarkdownTests", "change-v2-cases.json"),
  ].filter(Boolean)
  for (const path of candidates) {
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"))
  }
  throw new Error(`Could not find change-v2-cases.json in: ${candidates.join(", ")}`)
}

const CASES = loadCases()
const SCHEMA_BLOCKS_PATH = join(process.cwd(), "schema", "answer-blocks.v1.json")
const SCHEMA_V1_PATH = join(process.cwd(), "schema", "answer-change.v1.json")
const SCHEMA_V2_PATH = join(process.cwd(), "schema", "answer-change.v2.json")

function deepFreeze(value) {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) deepFreeze(value[i])
  } else {
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return Object.freeze(value)
}

function makeSchemaMatcher(blocksSchema, v1Schema, v2Schema) {
  const byId = new Map([
    [blocksSchema.$id, blocksSchema],
    [v1Schema.$id, v1Schema],
    [v2Schema.$id, v2Schema],
  ])
  function match(value, schema, root) {
    if (schema.$ref) {
      const hash = schema.$ref.indexOf("#/$defs/")
      if (hash > 0) {
        const docId = schema.$ref.slice(0, hash)
        const defName = schema.$ref.slice(hash + "#/$defs/".length)
        const targetRoot = byId.get(docId)
        if (!targetRoot) throw new Error(`Unknown $ref root: ${docId}`)
        return match(value, targetRoot.$defs[defName], targetRoot)
      }
      const defName = schema.$ref.replace(/^#\/\$defs\//, "")
      return match(value, root.$defs[defName], root)
    }
    if (schema.oneOf) {
      const matches = schema.oneOf.filter((branch) => match(value, branch, root))
      return matches.length === 1
    }
    if ("const" in schema && value !== schema.const) return false
    if (schema.enum && !schema.enum.includes(value)) return false
    if (schema.type) {
      if (schema.type === "array" && !Array.isArray(value)) return false
      if (schema.type === "object" && (typeof value !== "object" || value === null || Array.isArray(value))) return false
      if (schema.type === "string" && typeof value !== "string") return false
      if (schema.type === "boolean" && typeof value !== "boolean") return false
      if (schema.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) return false
      if (schema.type === "integer" && (!Number.isInteger(value) || !Number.isFinite(value))) return false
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
      if (schema.items && !value.every((item) => match(item, schema.items, root))) return false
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
          if (key in value && !match(value[key], propSchema, root)) return false
        }
      }
    }
    return true
  }
  return {
    matchSnapshot: (snap) => match(snap, v1Schema, v1Schema),
    matchChange: (ch) => {
      if (ch && ch.v === 1) return match(ch, v1Schema, v1Schema)
      if (ch && ch.v === 2) return match(ch, v2Schema, v2Schema)
      return false
    },
  }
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

function measureV2Wire(text, step = 1) {
  const doc = createAnswerDocument({ changeVersion: 2 })
  let view = emptyAnswerSnapshot
  let totalBytes = 0
  for (let i = 0; i < text.length; i += step) {
    const ch = doc.append(text.slice(i, i + step))
    assert.equal(ch.v, 2, "changeVersion: 2 must emit v: 2 on every append")
    const json = JSON.stringify(ch)
    totalBytes += Buffer.byteLength(json, "utf8")
    view = applyAnswerChange(view, JSON.parse(json))
  }
  const end = doc.finish()
  assert.equal(end.v, 2, "changeVersion: 2 must emit v: 2 on finish")
  const endJson = JSON.stringify(end)
  totalBytes += Buffer.byteLength(endJson, "utf8")
  view = applyAnswerChange(view, JSON.parse(endJson))

  const snap = doc.snapshot()
  assert.equal(snap.v, 1, "snapshot version stays 1")
  assert.deepEqual(plain(view), plain(snap), "receiver snapshot diverged from sender snapshot")
  assert.deepEqual(plain(snap.nodes), plain(parseAnswerDocument(text).nodes), "v2 document diverged from parseAnswerDocument")
  return totalBytes
}

function assertLinearWire(label, makeText, { maxBytes16k = 4_000_000, maxRatio = 2.2 } = {}) {
  const sizes = [4096, 8192, 16384]
  const bytes = []
  for (const n of sizes) {
    const b = measureV2Wire(makeText(n), 1)
    bytes.push(b)
    if (bytes.length >= 2) {
      const prev = bytes[bytes.length - 2]
      const ratio = b / prev
      assert.ok(
        ratio <= maxRatio,
        `${label}: wire doubling ${sizes[bytes.length - 2]} -> ${n} grew ${ratio.toFixed(3)}x (${prev} B -> ${b} B), limit ${maxRatio}x`,
      )
    }
  }
  const top = bytes[bytes.length - 1]
  assert.ok(
    top <= maxBytes16k,
    `${label}: 16 KB wire bytes = ${top.toLocaleString("en-US")} B exceeds budget ${maxBytes16k.toLocaleString("en-US")} B`,
  )
  return bytes
}

// ---- 1. Schema & package export contract ----

test("v2 schema file, package export, and shared change-v2-cases.json schema validity", () => {
  assert.ok(CASES.length >= 50, `Expected >= 50 v2 cases, got ${CASES.length}`)
  assert.equal(existsSync(SCHEMA_V2_PATH), true, "schema/answer-change.v2.json must exist")
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"))
  assert.equal(pkg.exports["./schema/change-v2"], "./schema/answer-change.v2.json")
  assert.equal(pkg.exports["./schema/change-v1"], "./schema/answer-change.v1.json")

  const blocksSchema = JSON.parse(readFileSync(SCHEMA_BLOCKS_PATH, "utf8"))
  const v1Schema = JSON.parse(readFileSync(SCHEMA_V1_PATH, "utf8"))
  const v2Schema = JSON.parse(readFileSync(SCHEMA_V2_PATH, "utf8"))
  assert.equal(v2Schema["x-schema-version"], 2)
  assert.ok(v2Schema.$id.endsWith("answer-change.v2.json"))

  const { matchSnapshot, matchChange } = makeSchemaMatcher(blocksSchema, v1Schema, v2Schema)
  for (const row of CASES) {
    assert.equal(matchSnapshot(row.snapshot), true, `snapshot schema failed: ${row.name}`)
    if (row.result) {
      assert.equal(matchSnapshot(row.result), true, `result schema failed: ${row.name}`)
      for (const ch of row.changes) {
        assert.equal(matchChange(ch), true, `valid change failed schema: ${row.name}`)
      }
    } else {
      assert.equal(matchSnapshot(row.snapshotAfter), true, `snapshotAfter schema failed: ${row.name}`)
      if (row.schemaInvalid) {
        assert.equal(
          row.changes.some((ch) => !matchChange(ch)),
          true,
          `expected schemaInvalid change to fail schema: ${row.name}`,
        )
      } else {
        for (const ch of row.changes) {
          assert.equal(matchChange(ch), true, `semantic error change failed schema: ${row.name}`)
        }
      }
    }
  }
})

// ---- 2. Every valid & invalid case in change-v2-cases.json ----

for (const row of CASES) {
  test(`change-v2-case: ${row.name}`, () => {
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
      assert.ok(caught instanceof AnswerDocumentError, `Expected AnswerDocumentError for ${row.name}, got ${caught}`)
      assert.equal(caught.code, row.error, `Wrong error code for ${row.name}: ${caught.message}`)
      assert.match(
        caught.message,
        row.error === "version"
          ? /\. Update this client, or ask the sender for blocks\.$/
          : /[^.]\. Ask the sender for a snapshot\.$/,
        `Wrong error guidance suffix for ${row.name}: ${caught.message}`,
      )
      if (row.error === "gap") {
        assert.ok(
          caught.message.includes(String(current.revision)) && caught.message.includes(String(row.changes[0].from)),
          `gap error must include both revisions: ${caught.message}`,
        )
      }
      assert.deepEqual(current, row.snapshotAfter, `rollback snapshot mismatch for ${row.name}`)
      assert.deepEqual(frozenStart, startCopy, `input snapshot was mutated for ${row.name}`)
    } else {
      let current = frozenStart
      for (const rawChange of row.changes) {
        const frozenChange = deepFreeze(structuredClone(rawChange))
        const prev = current
        current = applyAnswerChange(current, frozenChange)
        if (rawChange.to <= prev.revision) {
          assert.equal(current, prev, `already-applied v2 change must return same snapshot reference: ${row.name}`)
        }
      }
      assert.deepEqual(current, row.result, `result snapshot mismatch for ${row.name}`)
      assert.deepEqual(frozenStart, startCopy, `input snapshot was mutated for ${row.name}`)
    }
  })
}

// ---- 3. 16 KB proportional wire budget & <= 2.2x doubling ----

test("16 KB open table row wire budget <= 4 MB and doubling 4K -> 8K -> 16K <= 2.2x", () => {
  assertLinearWire(
    "open-table-cell-cjk",
    (n) => `| a | b |\n| --- | --- |\n| 1 | ${"文".repeat(n)} |`,
    { maxBytes16k: 4_000_000, maxRatio: 2.2 },
  )
  assertLinearWire(
    "open-table-cell-styled-runs",
    (n) => `| a | b |\n| --- | --- |\n| 1 | ${"a **b** ".repeat(Math.floor(n / 8))} |`,
    { maxBytes16k: 4_000_000, maxRatio: 2.2 },
  )
  assertLinearWire(
    "open-table-multi-cell-row",
    (n) => {
      const cells = 16
      const each = Math.floor(n / cells)
      const hdr = `|${" col |".repeat(cells)}\n|${" --- |".repeat(cells)}\n`
      const row = `|${` ${"a".repeat(each)} |`.repeat(cells)}`
      return hdr + row
    },
    { maxBytes16k: 4_000_000, maxRatio: 2.2 },
  )
})

test("16 KB open list item wire budget <= 4 MB and doubling 4K -> 8K -> 16K <= 2.2x", () => {
  assertLinearWire(
    "open-list-item-cjk",
    (n) => `- ${"文".repeat(n)}`,
    { maxBytes16k: 4_000_000, maxRatio: 2.2 },
  )
  assertLinearWire(
    "open-ordered-list-item-cjk",
    (n) => `1. ${"文".repeat(n)}`,
    { maxBytes16k: 4_000_000, maxRatio: 2.2 },
  )
  assertLinearWire(
    "open-list-item-styled-runs",
    (n) => `- ${"a `b` ".repeat(Math.floor(n / 6))}`,
    { maxBytes16k: 4_000_000, maxRatio: 2.2 },
  )
})

// ---- 4. Step-by-step v1 vs v2 replay equivalence & immutability ----

test("step-by-step v1 vs v2 replay equivalence across tables, lists, emoji, CJK, combining marks, sync, and finish", () => {
  const rand = mulberry32(20261230)
  const fixtures = [
    // Table with CJK, emoji, ZWJ family, skin tone, regional flag, combining marks, and bold/code runs
    [
      "# Travel Notes",
      "",
      "| City | Forecast | Packing |",
      "| --- | --- | --- |",
      "| 東京の天気 | 🌤 cafe\u0301 **light rain** | 👨‍👩‍👧‍👦 👋🏽 🇫🇷 |",
      "| 中文测试 | `क\u094d\u0937` and \u1112\u1161\u11ab | [map](https://example.com/map) |",
      "",
      "- Check ferry schedule 🇫🇷 and **confirm** departure",
      "  - Bring umbrella 🌤 for cafe\u0301 walk",
      "- Update reading list: 中文测试 with `notes` and 👨‍👩‍👧‍👦",
      "",
      "1. Tag release v2.4.0 🚀",
      "2. Publish changelog for 👋🏽 contributors",
    ].join("\n"),
    // Long open table row past SMALL=512 then new cells and rows
    `| Day | Summary | Detail |\n| --- | --- | --- |\n| Mon | ${"中文测试 ".repeat(140)}**steady** | 🚀 👨‍👩‍👧‍👦 e\u0301 |\n| Tue | clear | 🇫🇷 👋🏽 |`,
    // Long open list item past SMALL=512 then nested items and a table
    `- ${"reading note ".repeat(60)}**done** \`v1\`\n  - nested क\u094d\u0937 \u1112\u1161\u11ab\n- third item\n\n| K | V |\n| --- | --- |\n| a | ${"文".repeat(600)} |`,
    // Table without outer pipes
    `City | Rain\n--- | ---\nOslo | ${"2 mm ".repeat(120)}heavy\nBergen | 12 mm`,
  ]

  const V2_ONLY_KEYS = ["item", "row", "cell"]

  function assertNoV2Keys(change) {
    assert.equal(change.v, 1)
    for (const op of change.ops) {
      for (const key of V2_ONLY_KEYS) {
        assert.equal(key in op, false, `v1 change must not include '${key}': ${JSON.stringify(op)}`)
      }
    }
  }

  for (let f = 0; f < fixtures.length; f++) {
    const text = fixtures[f]
    // Test both step=1 and deterministic random chunk splits (including surrogate-splitting chunks)
    const splits = [
      Array.from({ length: text.length }, (_, i) => text.slice(i, i + 1)),
    ]
    for (let r = 0; r < 4; r++) {
      const chunks = []
      let pos = 0
      while (pos < text.length) {
        const len = 1 + Math.floor(rand() * (r % 2 === 0 ? 7 : 64))
        chunks.push(text.slice(pos, pos + len))
        pos += len
      }
      splits.push(chunks)
    }

    for (let s = 0; s < splits.length; s++) {
      const chunks = splits[s]
      const d1 = createAnswerDocument({ changeVersion: 1 })
      const d2 = createAnswerDocument({ changeVersion: 2 })
      let v1 = emptyAnswerSnapshot
      let v2 = emptyAnswerSnapshot
      const savedV2 = []

      for (let i = 0; i < chunks.length; i++) {
        const c1 = d1.append(chunks[i])
        const c2 = d2.append(chunks[i])
        assertNoV2Keys(c1)
        assert.equal(c2.v, 2)
        v1 = applyAnswerChange(deepFreeze(v1), deepFreeze(plain(c1)))
        v2 = applyAnswerChange(deepFreeze(v2), deepFreeze(plain(c2)))
        assert.deepEqual(plain(v1), plain(d1.snapshot()), `fixture ${f} split ${s} step ${i}: v1 receiver != sender`)
        assert.deepEqual(plain(v2), plain(d2.snapshot()), `fixture ${f} split ${s} step ${i}: v2 receiver != sender`)
        assert.deepEqual(plain(v2.nodes), plain(v1.nodes), `fixture ${f} split ${s} step ${i}: v2 nodes != v1 nodes`)
        assert.deepEqual(plain(v2), plain(v1), `fixture ${f} split ${s} step ${i}: v2 snapshot != v1 snapshot`)
        if (i % 19 === 0) savedV2.push([v2, structuredClone(v2)])
      }

      const f1 = d1.finish()
      const f2 = d2.finish()
      assertNoV2Keys(f1)
      assert.equal(f2.v, 2)
      v1 = applyAnswerChange(deepFreeze(v1), deepFreeze(plain(f1)))
      v2 = applyAnswerChange(deepFreeze(v2), deepFreeze(plain(f2)))
      assert.deepEqual(plain(v2), plain(v1), `fixture ${f} split ${s} finish: v2 != v1`)
      assert.deepEqual(plain(v2.nodes), plain(parseAnswerDocument(text).nodes), `fixture ${f} split ${s}: != parseAnswerDocument`)

      // Verify idempotent second finish emits v: 2 no-op on v2 and v: 1 no-op on v1
      const f1Again = d1.finish()
      const f2Again = d2.finish()
      assert.equal(f1Again.v, 1)
      assert.equal(f1Again.from, f1Again.to)
      assert.equal(f2Again.v, 2)
      assert.equal(f2Again.from, f2Again.to)

      // Exercise sync() edits (rewrite middle, append after reopen, revert, finish)
      const edits = [
        text + "\n\n- Added item with 🚀 and 中文",
        "# Replaced\n\n" + text,
        text.slice(0, Math.floor(text.length / 2)),
        text,
      ]
      for (const edited of edits) {
        const sc1 = d1.sync(edited)
        const sc2 = d2.sync(edited)
        assertNoV2Keys(sc1)
        assert.equal(sc2.v, 2)
        v1 = applyAnswerChange(deepFreeze(v1), deepFreeze(plain(sc1)))
        v2 = applyAnswerChange(deepFreeze(v2), deepFreeze(plain(sc2)))
        assert.deepEqual(plain(v2), plain(d2.snapshot()))
        assert.deepEqual(plain(v2), plain(v1))
      }
      const end1 = d1.finish()
      const end2 = d2.finish()
      v1 = applyAnswerChange(deepFreeze(v1), deepFreeze(plain(end1)))
      v2 = applyAnswerChange(deepFreeze(v2), deepFreeze(plain(end2)))
      assert.deepEqual(plain(v2), plain(v1))

      // No earlier snapshot was mutated
      for (const [snap, copy] of savedV2) {
        assert.deepEqual(plain(snap), copy, "earlier v2 snapshot was mutated")
      }
    }
  }
})

// ---- 5. Strict v1 preservation & changeVersion option validation ----

test("strict v1 default preservation, changeVersion validation, and snapshot v:1 enforcement", () => {
  assert.equal(ANSWER_CHANGE_VERSION, 1)

  const sample = "| A | B |\n| --- | --- |\n| 1 | " + "文".repeat(700) + " |\n\n- " + "note ".repeat(140)
  const dDefault = createAnswerDocument()
  const dExplicit1 = createAnswerDocument({ changeVersion: 1 })
  for (let i = 0; i < sample.length; i += 17) {
    const piece = sample.slice(i, i + 17)
    const cDef = dDefault.append(piece)
    const cExp = dExplicit1.append(piece)
    assert.equal(cDef.v, 1)
    assert.equal(JSON.stringify(cDef), JSON.stringify(cExp), "default and changeVersion:1 must produce identical bytes")
    for (const op of cDef.ops) {
      assert.equal("item" in op, false)
      assert.equal("row" in op, false)
      assert.equal("cell" in op, false)
    }
  }
  assert.equal(JSON.stringify(dDefault.finish()), JSON.stringify(dExplicit1.finish()))

  // Options object mutated after creation must not alter changeVersion
  const opts = { changeVersion: 1 }
  const dFixed = createAnswerDocument(opts)
  opts.changeVersion = 2
  assert.equal(dFixed.append("Hello").v, 1)

  const opts2 = { changeVersion: 2 }
  const dFixed2 = createAnswerDocument(opts2)
  opts2.changeVersion = 1
  const emptyChange = dFixed2.append("")
  assert.equal(emptyChange.v, 2)
  assert.equal(emptyChange.from, 0)
  assert.equal(emptyChange.to, 0)
  assert.deepEqual(emptyChange.ops, [])
  const plainChange = dFixed2.append("Plain paragraph")
  assert.equal(plainChange.v, 2)

  // Invalid changeVersion throws RangeError("changeVersion must be 1 or 2")
  for (const bad of [0, 3, -1, 1.5, Number.NaN, "2", null, true]) {
    assert.throws(
      () => createAnswerDocument({ changeVersion: bad }),
      (err) => err instanceof RangeError && err.message === "changeVersion must be 1 or 2",
      `Expected RangeError("changeVersion must be 1 or 2") for changeVersion=${String(bad)}`,
    )
  }

  // Snapshot with v: 2 is still rejected with 'version'
  assert.throws(
    () => applyAnswerChange({ ...emptyAnswerSnapshot, v: 2 }, { v: 2, from: 0, to: 1, ops: [] }),
    (err) => err instanceof AnswerDocumentError && err.code === "version",
  )
})
