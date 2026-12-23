import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createAnswerDocument, parseAnswerDocument, readAnswerNodes } from "./dist/answer-document.js"
import { parseAnswerMarkdown, validateAnswerBlocks } from "./dist/index.js"
import { shownLength } from "./scripts/hold-oracle.mjs"

const CASES = JSON.parse(readFileSync("Tests/AnswerMarkdownTests/document-cases.json", "utf8"))
const plain = (value) => JSON.parse(JSON.stringify(value))
const EMPTY = { v: 1, revision: 0, finished: false, withheld: 0, nodes: [] }

/** A receiver in a few lines: applies one change to plain JSON data, and checks every position. */
function apply(snapshot, { v, from, to, ops, finished = snapshot.finished, withheld = snapshot.withheld }) {
  assert.equal(v, 1)
  assert.equal(from, snapshot.revision)
  assert.ok(to === from ? ops.length === 0 : to === from + 1)
  const nodes = snapshot.nodes.slice()
  for (const { op, at, ...rest } of ops) {
    assert.ok(Number.isInteger(at) && at >= 0 && at <= nodes.length)
    if (op === "splice") {
      assert.ok(at + rest.remove <= nodes.length && rest.remove + rest.nodes.length > 0)
      nodes.splice(at, rest.remove, ...rest.nodes)
    } else if (op === "settle") {
      assert.ok(rest.count >= 1 && at + rest.count <= nodes.length)
      for (let i = at; i < at + rest.count; i++) nodes[i] = { ...nodes[i], settled: true }
    } else {
      const node = nodes[at]
      assert.equal(node.settled, false)
      const block = { ...node.block }
      const key = { table: "rows", list: "items", p: "runs", heading: "runs", quote: "runs" }[block.type]
      if (op === "children") {
        assert.ok(rest.keep <= block[key].length)
        block[key] = [...block[key].slice(0, rest.keep), ...rest.add]
        assert.equal("marks" in rest, block.type === "list")
        nodes[at] = { ...node, block, ...(rest.marks ? { marks: [...node.marks.slice(0, rest.keep), ...rest.marks] } : {}) }
        assert.ok(block[key].length || block.type === "table")
      } else {
        assert.equal(op, "text")
        const cut = (text) => {
          assert.ok(rest.keep <= text.length)
          assert.ok(!/[\ud800-\udbff]$/.test(text.slice(0, rest.keep)))
          return text.slice(0, rest.keep) + rest.add
        }
        if (rest.run === undefined) {
          assert.equal(block.type, "code")
          block.text = cut(block.text)
        } else block[key] = block[key].map((run, i) => (i === rest.run ? { ...run, text: cut(run.text) } : run))
        nodes[at] = { ...node, block }
      }
    }
  }
  return { v, revision: to, finished, withheld, nodes }
}

/** Follows a document from its changes alone, and compares with the snapshot and the oracle after every call. */
function follow(options = {}) {
  const document = createAnswerDocument(options)
  let view = EMPTY
  const take = (change) => {
    view = apply(view, plain(change))
    assert.deepEqual(plain(document.snapshot()), view)
    return change
  }
  return { document, take, get view() { return view } }
}
const oracle = (text, finished, options) => plain(readAnswerNodes(finished ? text : text.slice(0, shownLength(text)), finished, options))

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rand = mulberry32(20261223)
const pick = (list) => list[Math.floor(rand() * list.length)]
const times = (min, max, make) => Array.from({ length: min + Math.floor(rand() * (max - min + 1)) }, make)
const word = () => pick(["alpha", "café", "cafe\u0301", "東京", "👩‍💻", "🚀", "𐐀", "x_1", "Q3", "5 * 3", "a|b", "$5"])
const inline = () => pick([word, word, word, () => `**${word()}**`, () => `*${word()}*`, () => `\`${word()}\``, () => `\\(${word()}*b\\)`, () => `$$${word()}*b$$`,
  () => `\\[${word()}\\]`, () => `[${word()}](https://example.com)`, () => `[${word()}](ref:doc-a)`, () => `[${pick([1, 2])}]`, () => "`", () => "**", () => "[", () => "\\(", () => "$$"])()
const line = () => times(1, 7, inline).join(" ")
const chart = () => "```chart\n" + JSON.stringify({ title: word(), kind: "bar", labels: ["a", "b"], series: [{ label: "s\ud800", values: [1, 2.5] }] }) + "\n```"
const block = () => pick([
  () => `${pick(["#", "##", "###"])} ${line()}`, () => `**${word()}:**`, line, line, () => times(1, 3, line).join("\n"),
  () => times(1, 5, () => `${pick(["", "  ", "\t"])}${pick(["-", "*", "•"])} ${line()}`).join("\n"),
  () => times(1, 5, (_, i) => `${pick(["", "   "])}${i + 1}${pick([".", ")"])} ${line()}`).join("\n"),
  () => times(1, 3, () => `>${pick([" ", "", " [!NOTE] "])}${line()}`).join(pick(["\n", "\n>\n"])), () => "---",
  () => ["| A | B |", "| -- | :-: |", ...times(0, 4, () => `| ${line()} | ${line()} |`)].join("\n"),
  () => `\`\`\`${pick(["", "ts", "ts title=x", "diff"])}\n${times(0, 3, line).join("\n")}\n\`\`\``, () => "````md\n```js\nx\n```\n````", () => `$$\n${line()}\n$$`, () => `\\[\n${line()}\n\\]`, chart,
  () => "```options\n" + times(1, 3, () => pick([`${word()} :: ${word()} :: why`, ":: bad", "", word()])).join("\n") + "\n```",
  () => "```insights\n" + pick([() => `${word()} :: 1 :: note\nbad`, () => '[{"label":"A","value":"1"},{"label":2}]', () => '[{"label":"A",}]'])() + "\n```",
  () => `\`\`\`tools\n${pick(["search :: x", ":: y", "\n"])}\n\`\`\``, () => "```context\ndoc-1\nno\n- person-a\n\n```", () => "```box\nbody\n```"])()
const atoms = ["*", "**", "***", "`", "```", "````", "$", "$$", "\\", "\\(", "\\)", "\\[", "\\]", "[", "]", "](", "(", ")", " ", "\t", "\n", "\n", "\n\n", "\r\n", "\r", "|", "--|--", "|--|--|\n", "> ", ">", "- ", "1. ", "12", "# ", "#", "---", "a", "word ", "🚀", "\ud83d", "\ude80", "\u0301", "\u2028", "\ufeff", "::", "context\n", "options\n", "chart\n", "doc-1\n", "{}"]
const makeText = (i) => {
  if (i % 4 === 3) return times(1, 40, () => pick(atoms)).join("")
  const text = times(1, 6, block).join(pick(["\n\n", "\n\n", "\n", "\r\n\r\n"]))
  return i % 4 === 2 ? text.slice(0, Math.floor(rand() * text.length)) : text + pick(["", "\n"])
}
/** Pads the active block past the size where the engine starts to use checkpoints. */
const long = (text, i) => (i % 3 ? text : pick(["word ".repeat(110), "- item\n".repeat(80), "| a | b |\n|--|--|\n" + "| 1 | *2* |\n".repeat(50), "> quote *x*\n".repeat(50), "```js\n" + "let x = 1\n".repeat(60), "$$\n" + "x + y\n".repeat(90)]) + text)
const isHigh = (text, at) => /[\ud800-\udbff]/.test(text[at - 1] ?? "") && /[\udc00-\udfff]/.test(text[at] ?? "")
const wellFormed = (text) => text.toWellFormed()
const seen = (text) => wellFormed(/[\ud800-\udbff]$/.test(text) ? text.slice(0, -1) : text)

test("the shared document cases give the same nodes in one call, one unit at a time, and from the full grammar", () => {
  assert.equal(CASES.length, 25)
  for (const { name, markdown, final, withheld, nodes } of CASES) {
    for (const step of [markdown.length, 1]) {
      const { document, take, ...followed } = follow()
      for (let i = 0; i < markdown.length; i += step) take(document.append(markdown.slice(i, i + step)))
      if (final) take(document.finish())
      const snapshot = plain(document.snapshot())
      assert.deepEqual({ withheld: snapshot.withheld, nodes: snapshot.nodes }, { withheld, nodes }, name)
      assert.equal(snapshot.finished, final)
      void followed
    }
    if (final) {
      const parsed = plain(parseAnswerDocument(markdown))
      assert.deepEqual(parsed, { v: 1, revision: 1, finished: true, withheld, nodes }, name)
    }
  }
})

test("any split gives the nodes of the full grammar, through the changes alone", () => {
  const options = { customFences: { box: (body) => ({ type: "quote", runs: [{ text: body }] }) } }
  for (let i = 0; i < 3000; i++) {
    const text = long(makeText(i), i)
    const size = pick([1, 8, 64, 512, 4096])
    const from = size === 1 && text.length > 500 ? text.length - 200 : 0
    const { document, take, ...rest } = follow(options)
    void rest
    if (from) take(document.append(text.slice(0, from)))
    for (let at = from; at < text.length;) {
      const end = Math.min(text.length, at + (size === 1 ? 1 : 1 + Math.floor(rand() * size)))
      const before = document.snapshot()
      const settled = before.nodes.filter((node) => node.settled)
      take(document.append(text.slice(at, end)))
      const { withheld, nodes } = plain(document.snapshot())
      const expected = oracle(seen(text.slice(0, end)), false, options)
      assert.deepEqual({ withheld, nodes }, expected, JSON.stringify([text.slice(0, end), i]))
      // A settled node never changes, and keeps its object.
      settled.forEach((node, k) => assert.equal(document.snapshot().nodes[k], node))
      assert.equal(new Set(nodes.map((node) => node.key)).size, nodes.length)
      const { chars, held } = document.stats()
      const text16 = text.slice(0, end)
      assert.equal(chars, text16.length)
      assert.equal(held, text16.length - shownLength(seen(text16)))
      at = end
    }
    take(document.finish())
    const { withheld, nodes } = plain(document.snapshot())
    assert.deepEqual({ withheld, nodes }, oracle(wellFormed(text), true, options), JSON.stringify(text))
    assert.deepEqual(plain(parseAnswerDocument(text, options)).nodes, nodes)
    assert.ok(validateAnswerBlocks(nodes.map((node) => node.block)).valid)
  }
})
