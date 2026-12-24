// The document API next to v1 patches: what one 64-character append costs from the parser to the state on the other side,
// how much JSON a streamed answer sends, and how much text the parser reads for pieces of 1 to 64 characters. The final state is checked outside the timers. No rendering.
import assert from "node:assert/strict"
import { performance } from "node:perf_hooks"
import {
  applyAnswerBlockPatches, applyAnswerChange, createAnswerDocument, createAnswerMarkdownStream, emptyAnswerSnapshot,
} from "../dist/index.js"

const DELTA = 64
const WARMUPS = 5
const ROUNDS = 50
const shapes = {
  paragraph: ["", "An **important** result with *more* evidence and `code`. "],
  table: ["| A | B |\n| -- | -- |\n", "| **alpha** | beta |\n"],
  list: ["", "- An **item** with `code`\n"],
  fence: ["```js\n", "  const value = 123;\n"],
  mixed: ["", "# Report\n\nAn **important** result.\n\n- item\n\n"],
}
const source = (shape, size) => {
  const [header, pattern] = shapes[shape]
  return (header + pattern.repeat(Math.ceil(size / pattern.length))).slice(0, size)
}
const quantile = (values, p) => values.toSorted((a, b) => a - b)[Math.ceil(p * values.length) - 1]

function sides(mode) {
  if (mode === "patches") {
    const stream = createAnswerMarkdownStream({ streaming: true })
    const blocks = []
    return {
      send: (delta) => JSON.stringify(stream.append(delta).patches),
      receive: (json) => applyAnswerBlockPatches(blocks, JSON.parse(json)),
      check: () => assert.deepEqual(JSON.parse(JSON.stringify(blocks)), JSON.parse(JSON.stringify(stream.append("").blocks))),
    }
  }
  const document = createAnswerDocument()
  let view = emptyAnswerSnapshot
  return {
    send: (delta) => JSON.stringify(document.append(delta)),
    receive: (json) => { view = applyAnswerChange(view, JSON.parse(json)) },
    check: () => assert.deepEqual(JSON.parse(JSON.stringify(view)), JSON.parse(JSON.stringify(document.snapshot()))),
  }
}

for (const shape in shapes) {
  for (const kib of [100, 1024]) {
    const start = kib * 1024
    const text = source(shape, start + (WARMUPS + ROUNDS) * DELTA)
    for (const mode of ["patches", "changes"]) {
      const side = sides(mode)
      side.receive(side.send(text.slice(0, start)))
      const times = []
      const sizes = []
      for (let round = -WARMUPS; round < ROUNDS; round++) {
        const at = start + (round + WARMUPS) * DELTA
        const delta = text.slice(at, at + DELTA)
        const began = performance.now()
        const json = side.send(delta)
        side.receive(json)
        const elapsed = performance.now() - began
        if (round >= 0) { times.push(elapsed); sizes.push(json.length) }
      }
      side.check()
      console.log(JSON.stringify({
        case: "append", shape, mode, kib, deltaChars: DELTA, warmups: WARMUPS, n: ROUNDS,
        p50Ms: +quantile(times, 0.5).toFixed(4), p95Ms: +quantile(times, 0.95).toFixed(4), maxMs: +Math.max(...times).toFixed(4),
        jsonChars: quantile(sizes, 0.5),
      }))
    }
  }
}

for (const shape in shapes) {
  const text = source(shape, 100 * 1024)
  const side = sides("changes")
  let sent = 0
  for (let at = 0; at < text.length; at += DELTA) {
    const json = side.send(text.slice(at, at + DELTA))
    sent += json.length
    side.receive(json)
  }
  side.check()
  console.log(JSON.stringify({ case: "whole answer", shape, mode: "changes", kib: 100, deltaChars: DELTA, jsonCharsPerSourceChar: +(sent / text.length).toFixed(2) }))
}

// An open row or item is read again for each piece, so small pieces and long rows read more. This does not depend on the load.
const rows = { ...shapes, "wide table": [`|${" A |".repeat(8)}\n|${" -- |".repeat(8)}\n`, `| ${"cell text here | ".repeat(8)}\n`] }
for (const shape in rows) {
  const [header, pattern] = rows[shape]
  const text = (header + pattern.repeat(Math.ceil(128 * 1024 / pattern.length))).slice(0, 128 * 1024)
  for (const deltaChars of [1, 4, 8, 64]) {
    const document = createAnswerDocument()
    for (let at = 0; at < text.length; at += deltaChars) document.append(text.slice(at, at + deltaChars))
    console.log(JSON.stringify({ case: "work", shape, kib: 128, lineChars: pattern.length, deltaChars, readCharsPerSourceChar: +(document.stats().parsed / text.length).toFixed(1) }))
  }
}
