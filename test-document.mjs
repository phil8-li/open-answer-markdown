import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createAnswerDocument, parseAnswerDocument, readAnswerNodes } from "./dist/answer-document.js"
import {
  applyAnswerChange, createAnswerMarkdownStream, emptyAnswerSnapshot, parseAnswerChart, parseAnswerMarkdown, validateAnswerBlocks,
} from "./dist/index.js"
import { generateDocumentInputs } from "./scripts/generate-document-corpus.mjs"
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
const wellFormed = (text) => text.toWellFormed()
const read = (text, finished, options) => readAnswerNodes(wellFormed(finished ? text : text.slice(0, shownLength(text))), finished, options)
const oracle = (text, finished, options) => {
  const { withheld, nodes } = read(text, finished, options)
  return { withheld, nodes: plain(nodes) }
}

/** The rejected references and the nodes without their keys, which depend on the edits. */
const unkeyed = ({ withheld, nodes }) => ({ withheld, nodes: plain(nodes).map(({ key, ...node }) => node) })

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
  () => ["A | B", "--- | ---", ...times(0, 4, () => `${line()} | ${line()}`)].join("\n"),
  () => `\`\`\`${pick(["", "ts", "ts title=x", "diff"])}\n${times(0, 3, line).join("\n")}\n\`\`\``, () => "````md\n```js\nx\n```\n````", () => `$$\n${line()}\n$$`, () => `\\[\n${line()}\n\\]`, chart,
  () => "```options\n" + times(1, 3, () => pick([`${word()} :: ${word()} :: why`, ":: bad", "", word()])).join("\n") + "\n```",
  () => "```insights\n" + pick([() => `${word()} :: 1 :: note\nbad`, () => '[{"label":"A","value":"1"},{"label":2}]', () => '[{"label":"A",}]'])() + "\n```",
  () => `\`\`\`tools\n${pick(["search :: x", ":: y", "\n"])}\n\`\`\``, () => "```context\ndoc-1\nno\n- person-a\n\n```", () => "```box\nbody\n```"])()
const atoms = ["*", "**", "***", "`", "```", "````", "$", "$$", "\\", "\\(", "\\)", "\\[", "\\]", "[", "]", "](", "(", ")", " ", "\t", "\n", "\n", "\n\n", "\r\n", "\r", "|", "--|--", "|--|--|\n", "> ", ">", "- ", "1. ", "12", "# ", "#", "---", "a", "word ", "🚀", "\ud83d", "\ude80", "\u0301", "\u2028", "\ufeff", "ordinary words that go on for a while without any marker in them at all, ", "::", "context\n", "options\n", "chart\n", "doc-1\n", "{}"]
const makeText = (i) => {
  if (i % 4 === 3) return times(1, 40, () => pick(atoms)).join("")
  const text = times(1, 6, block).join(pick(["\n\n", "\n\n", "\n", "\r\n\r\n"]))
  return i % 4 === 2 ? text.slice(0, Math.floor(rand() * text.length)) : text + pick(["", "\n"])
}
/** Pads the active block past the size where the engine starts to use checkpoints. */
const long = (text, i) => (i % 3 ? text : pick(["word ".repeat(110), "- item\n".repeat(80), "| a | b |\n|--|--|\n" + "| 1 | *2* |\n".repeat(50), "> quote *x*\n".repeat(50), "```js\n" + "let x = 1\n".repeat(60), "$$\n" + "x + y\n".repeat(90)]) + text)
const isHigh = (text, at) => /[\ud800-\udbff]/.test(text[at - 1] ?? "") && /[\udc00-\udfff]/.test(text[at] ?? "")

test("the shared document cases give the same nodes in one call, one unit at a time, and from the full grammar", () => {
  assert.equal(CASES.length, 27)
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
    const from = size < 64 && text.length > 300 ? text.length - 20 * Math.min(size, 8) - 40 : 0
    const { document, take, ...rest } = follow(options)
    void rest
    if (from) take(document.append(text.slice(0, from)))
    for (let at = from; at < text.length;) {
      const end = Math.min(text.length, at + (size === 1 ? 1 : 1 + Math.floor(rand() * size)))
      const before = document.snapshot()
      const settled = before.nodes.filter((node) => node.settled)
      take(document.append(text.slice(at, end)))
      const { withheld, nodes } = plain(document.snapshot())
      const expected = oracle(text.slice(0, end), false, options)
      assert.deepEqual({ withheld, nodes }, expected, JSON.stringify([text.slice(0, end), i]))
      // A settled node never changes, and keeps its object.
      settled.forEach((node, k) => assert.equal(document.snapshot().nodes[k], node))
      assert.equal(new Set(nodes.map((node) => node.key)).size, nodes.length)
      const { chars, held } = document.stats()
      const text16 = text.slice(0, end)
      assert.equal(chars, text16.length)
      assert.equal(held, text16.length - shownLength(text16))
      at = end
    }
    take(document.finish())
    const { withheld, nodes } = plain(document.snapshot())
    assert.deepEqual({ withheld, nodes }, oracle(wellFormed(text), true, options), JSON.stringify(text))
    assert.deepEqual(plain(parseAnswerDocument(text, options)).nodes, nodes)
    assert.ok(validateAnswerBlocks(nodes.map((node) => node.block)).valid)
  }
})

/** The key rules written from their definition, over whole texts and with no state but the nodes. */
class KeyModel {
  text = ""
  finished = false
  rewrites = 0
  nodes = []
  constructor(options) { this.options = options }
  read(text, finished) {
    const { nodes, boundaries } = read(text, finished, this.options)
    return { nodes: nodes.map((node) => ({ start: Number(node.key), type: node.block.type })), boundaries: [{ offset: 0, count: 0 }, ...boundaries] }
  }
  fresh(node) { return { ...node, key: this.rewrites ? `${node.start}.${this.rewrites}` : `${node.start}` } }
  // While text only grows, the block at the same start keeps its key.
  grow(text, finished) {
    const old = new Map(this.nodes.map((node) => [node.start, node.key]))
    this.nodes = this.read(text, finished).nodes.map((node) => (old.has(node.start) ? { ...node, key: old.get(node.start) } : this.fresh(node)))
    this.text = text
    this.finished = finished
  }
  replace(text) {
    this.rewrites++
    const before = this.text
    let prefix = 0, suffix = 0
    while (prefix < Math.min(before.length, text.length) && before[prefix] === text[prefix]) prefix++
    while (suffix < Math.min(before.length, text.length) - prefix && before.at(-1 - suffix) === text.at(-1 - suffix)) suffix++
    const was = this.read(before, false), now = this.read(text, false), shift = text.length - before.length
    const start = was.boundaries.filter(({ offset, count }) => offset <= prefix && now.boundaries.some((b) => b.offset === offset && b.count === count)).at(-1)
    const stop = now.boundaries.find(({ offset }) => offset >= start.offset && offset >= text.length - suffix && was.boundaries.some((b) => b.offset === offset - shift))
    const oldStop = stop && was.boundaries.find((b) => b.offset === stop.offset - shift).count
    const nodes = this.nodes.slice(0, start.count)
    const window = now.nodes.slice(start.count, stop?.count), old = this.nodes.slice(start.count, stop ? oldStop : undefined)
    let paired = true
    window.forEach((node, i) => {
      paired &&= old[i]?.type === node.type
      nodes.push(paired ? { ...node, key: old[i].key } : this.fresh(node))
    })
    if (stop) {
      const keys = new Map(this.nodes.slice(oldStop).map((node) => [node.start + shift, node.key]))
      for (const node of now.nodes.slice(stop.count)) nodes.push({ ...node, key: keys.get(node.start) })
    }
    this.nodes = nodes
    this.text = text
    this.finished = false
  }
  sync(text) { text.startsWith(this.text) ? this.grow(text, false) : this.replace(text) }
}

test("a rewrite reads only the changed part and keeps the keys and objects of the rest", () => {
  const cut = (text) => { let at = Math.floor(rand() * (text.length + 1)); while (isHigh(text, at)) at--; return at }
  const edits = [
    (t) => { const at = cut(t); return t.slice(0, at) + pick([word, block, () => "\n\n", () => pick(atoms)])() + t.slice(at) },
    (t) => { const [a, b] = [cut(t), cut(t)].sort((x, y) => x - y); return t.slice(0, a) + t.slice(b) },
    (t) => { const a = cut(t), b = Math.min(t.length, a + 20); return t.slice(0, a) + line() + t.slice(isHigh(t, b) ? b + 1 : b) },
    (t) => t.slice(0, cut(t)), (t) => block() + "\n\n" + t, (t) => t + pick(["\n", " ", "- x", block()]), (t) => t, () => makeText(0),
    (t) => { const lines = t.split("\n"); lines.splice(Math.floor(rand() * lines.length), 1 + Math.floor(rand() * 2), ...times(0, 2, line)); return lines.join("\n") },
  ]
  const options = { acceptReference: (id) => id !== "no", customFences: { box: () => ({ type: "list", items: [[{ text: "a" }], [{ text: "b" }]] }) } }
  for (let i = 0; i < 2500; i++) {
    const { document, take } = follow(options)
    const model = new KeyModel(options)
    let text = wellFormed(long(makeText(i), i))
    const history = [text]
    take(document.append(text))
    model.grow(text, false)
    for (let k = 0; k < 6; k++) {
      const kind = rand()
      if (kind < 0.2 && !model.finished) {
        const delta = wellFormed(pick([word, block, () => pick(atoms)])())
        history.push([delta])
        text += delta
        take(document.append(delta))
        model.grow(text, false)
      } else if (kind < 0.35) {
        history.push("finish")
        take(document.finish())
        if (!model.finished) model.grow(text, true)
      } else {
        // One in five edits is taken back.
        const before = text
        text = wellFormed(pick(edits)(text))
        history.push({ sync: text })
        take(document.sync(text))
        model.sync(text)
        if (rand() < 0.2) {
          text = before
          history.push({ sync: text })
          take(document.sync(text))
          model.sync(text)
        }
      }
      const { withheld, nodes } = plain(document.snapshot())
      const expected = oracle(text, model.finished, options)
      assert.deepEqual({ withheld, nodes: nodes.map((node, j) => ({ ...node, key: expected.nodes[j]?.key })) }, expected, JSON.stringify(history))
      assert.deepEqual(nodes.map((node) => node.key), model.nodes.map((node) => node.key), JSON.stringify(history))
      assert.equal(new Set(model.nodes.map((node) => node.key)).size, nodes.length)
      assert.equal(document.stats().rewrites, model.rewrites)
    }
  }
})

test("a table row that starts with backticks does not confuse the hold rule after an edit", () => {
  const doc = createAnswerDocument()
  doc.append("|x|\n```a\n```\n- x")
  const key = doc.snapshot().nodes.at(-1).key
  doc.sync("```b\n```\n- x")
  assert.equal(doc.snapshot().nodes.at(-1).key, key)
  const table = "| A | B |\n|--|--|\n| 1 | 2 |\n````|--|--|\n\n"
  for (const [before, after] of [[table + "- - - - x", table + "- - -"], [table + "- one\n\n- two\n- ", table.replace("````", "x") + "- one\n\n- two\n- "],
    [table.replace("````", "x") + "- one\n\n- two\n- ", table + "- one\n\n- two\n- "], ["> x\n> a|b\n--|--\n> c|d\n--|-- x", "> x\n> a|b\n--|--\n> c|d\n--|"]]) {
    const { document, take } = follow()
    for (const text of [before, after, before + "\n", after]) {
      take(document.sync(text))
      assert.deepEqual(unkeyed(document.snapshot()), unkeyed(oracle(text, false)), JSON.stringify(text))
      assert.equal(document.stats().held, text.length - shownLength(text))
    }
  }
})

test("a call that throws changes nothing, and the same call can be made again", () => {
  let failing = false, seenIds = []
  const { document, take } = follow({
    acceptReference(id) {
      if (failing && id === "doc-3") throw new Error("catalog is offline")
      seenIds.push(id)
      return id !== "doc-2"
    },
  })
  take(document.append("Intro\n\n- a\n- b\n\n```context\ndoc-1\n"))
  const before = document.snapshot(), stats = document.stats()
  failing = true
  const delta = "doc-2\n\ndoc-3\ndoc-"
  for (let i = 0; i < 3; i++) assert.throws(() => document.append(delta), /offline/)
  assert.throws(() => document.sync("Intro\n\n```context\ndoc-3\n```\n"), /offline/)
  assert.equal(document.snapshot(), before)
  assert.deepEqual(document.stats(), stats)
  failing = false
  seenIds = []
  take(document.append(delta))
  take(document.append("4\n```\nDone"))
  take(document.finish())
  // Each complete line once, no blank line, and no half of an ID.
  assert.deepEqual(seenIds, ["doc-2", "doc-3", "doc-4"])
  assert.deepEqual(plain(document.snapshot().nodes[2].block), { type: "context", refs: ["doc-1", "doc-3", "doc-4"] })
  assert.equal(document.snapshot().withheld, 1)
  assert.equal(JSON.stringify(document.snapshot()).includes("doc-2"), false)
})

test("a finish that throws leaves the document open", () => {
  let failing = true
  const { document, take } = follow({ acceptReference: () => { if (failing) throw new Error("offline"); return true } })
  take(document.append("Text\n\n```context\ndoc-1"))
  const before = document.snapshot()
  assert.throws(() => document.finish(), /offline/)
  assert.equal(document.snapshot(), before)
  failing = false
  take(document.append("2"))
  take(document.finish())
  assert.deepEqual(plain(document.snapshot().nodes[1].block), { type: "context", refs: ["doc-12"] })
})

test("limits and wrong calls give a coded error without document text", () => {
  const code = (action, expected) => assert.throws(action, (error) => {
    assert.equal(error.name, "AnswerDocumentError")
    assert.equal(error.code, expected)
    assert.equal(error.message.includes("secret"), false)
    return true
  })
  const { document, take } = follow({ maxChars: 20 })
  take(document.append("secret text"))
  code(() => document.append("secret text"), "limit")
  code(() => document.sync("secret text and more text"), "limit")
  code(() => parseAnswerDocument("secret text and more text", { maxChars: 20 }), "limit")
  take(document.append(" 123456789".slice(0, 9)))
  code(() => document.append("x"), "limit")
  take(document.finish())
  code(() => document.append("x"), "finished")
  code(() => document.append(""), "finished")
  const revision = document.snapshot().revision
  assert.deepEqual(document.finish(), { v: 1, from: revision, to: revision, ops: [] })

  // A limit that is not a number allows nothing, and a later change of the options has no effect.
  for (const maxChars of [Number.NaN, -1]) {
    const closed = createAnswerDocument({ maxChars })
    code(() => closed.append("secret"), "limit")
    code(() => closed.sync("secret"), "limit")
    code(() => parseAnswerDocument("secret", { maxChars }), "limit")
    assert.deepEqual(plain(closed.snapshot()), EMPTY)
  }
  const options = { maxChars: 6 }
  const fixed = createAnswerDocument(options)
  options.maxChars = 100
  fixed.append("secret")
  code(() => fixed.append("x"), "limit")
  createAnswerDocument({ maxChars: Infinity }).append("secret")

  const inner = []
  const recursive = createAnswerDocument({
    acceptReference() {
      for (const call of [() => recursive.append("x"), () => recursive.sync("x"), () => recursive.finish()]) {
        try { call() } catch (error) { inner.push(error.code) }
      }
      return true
    },
  })
  recursive.append("```context\ndoc-1\n")
  assert.deepEqual(inner, ["recursive", "recursive", "recursive"])
  assert.deepEqual(plain(recursive.snapshot().nodes[0].block), { type: "context", refs: ["doc-1"] })
})

test("a handler for a closed fence runs once, and its result is checked and detached", () => {
  let calls = 0
  const shared = { type: "quote", runs: [{ text: "half \ud800" }] }
  const { document, take } = follow({
    customFences: Object.assign(Object.create({ inherited: () => shared }), {
      box(body, tag) { calls++; assert.deepEqual([body, tag], ["one\n", "box"]); return shared },
      tools() { throw new Error("built-in tags win") }, bad: () => ({ type: "p", runs: [] }), throws() { throw new Error("no") }, none: () => null,
    }),
  })
  for (const unit of "```box\none\n\n```") take(document.append(unit))
  assert.equal(calls, 0)
  assert.equal(document.snapshot().nodes[0].block.type, "code")
  take(document.append("\n"))
  take(document.append("After\n\n" + "word ".repeat(200)))
  shared.runs[0].text = "changed"
  assert.equal(calls, 1)
  assert.deepEqual(plain(document.snapshot().nodes[0]), { key: "0", settled: true, block: { type: "quote", runs: [{ text: "half \ufffd" }] } })
  for (const tag of ["bad", "throws", "none", "inherited", "BOX"]) {
    const { nodes } = parseAnswerDocument(`\`\`\`${tag}\nx\n\`\`\``, { customFences: { bad: () => ({ type: "p", runs: [] }), throws() { throw new Error("no") }, none: () => null } })
    assert.deepEqual(plain(nodes[0].block), { type: "code", text: "x", lang: tag })
  }
  assert.equal(parseAnswerDocument("```tools\nsearch\n```", { customFences: { tools: () => shared } }).nodes[0].block.type, "tools")
})

test("a list from a custom fence has a mark for each item, also when an edit pairs it with a list that is still open", () => {
  const items = [[{ text: "a" }], [{ text: "b" }]]
  const options = { customFences: { steps: () => ({ type: "list", items }) } }
  for (const [space, indent] of [["", 0], ["  ", 2], ["\t ", 5]]) {
    const text = `${space}\`\`\`steps\nx\n\`\`\`\n`
    const expected = { key: "0", settled: true, block: { type: "list", items }, marks: [{ indent }, { indent }] }
    assert.deepEqual(plain(parseAnswerDocument(text, options).nodes), [expected])
    for (const step of [1, text.length]) {
      const { document, take } = follow(options)
      for (let i = 0; i < text.length; i += step) take(document.append(text.slice(i, i + step)))
      assert.deepEqual(plain(document.snapshot().nodes), [expected])
      assert.throws(() => { document.snapshot().nodes[0].marks[0].indent = 9 }, TypeError)
    }
    const { document, take } = follow(options)
    take(document.append("- item one\n"))
    for (const next of [text, "- item one\n", text.trimEnd(), "  1. item\n- a | b\n", text]) {
      take(document.sync(next))
      assert.deepEqual(unkeyed(document.snapshot()), unkeyed(oracle(next, false, options)))
      take(document.finish())
      assert.deepEqual(unkeyed(document.snapshot()), unkeyed(oracle(next, true, options)))
    }
    assert.equal(document.stats().rewrites, 5)
  }
})

test("the host is asked once about each line and each fence until a rewrite, also after a finish", () => {
  const listen = () => {
    const calls = []
    return { calls, options: {
      acceptReference(id) { calls.push(id); return id !== "no" },
      customFences: { box(body) { calls.push({ body }); return { type: "quote", runs: [{ text: body || "empty" }] } }, none(body) { calls.push({ body }); return null } },
    } }
  }
  const part = () => pick([line, () => "```context\n" + times(0, 4, () => pick(["doc-1", "doc-1", "- doc-2", "no", ""])).join("\n") + "\n```", () => `  \`\`\`${pick(["box", "none"])}\n${times(0, 3, word).join("\n")}\n\`\`\``,
    () => "```box\n" + "long body\n".repeat(80) + pick(["", " ".repeat(1025)]) + "```", () => "```context\n" + "doc-3\n".repeat(100) + "```"])()
  for (let i = 0; i < 600; i++) {
    const text = times(1, 5, part).join(pick(["\n", "\n\n", "\r\n"])) + pick(["", "\n"])
    const whole = listen()
    readAnswerNodes(text, true, whole.options)
    const { calls, options } = listen()
    const { document, take } = follow(options)
    for (let at = 0; at < text.length;) {
      let end = Math.min(text.length, at + 1 + Math.floor(rand() * pick([4, 60, 2000])))
      // A finish completes the last line, so the document finishes only where a line is whole.
      const finishes = rand() < 0.4
      if (finishes) while (end < text.length && text[end - 1] !== "\n" && !/^\r?\n/.test(text.slice(end, end + 2))) end++
      if (isHigh(text, end)) end++
      take(document.sync(text.slice(0, end)))
      if (finishes) for (let k = 0; k < 2; k++) {
        take(document.finish())
        assert.deepEqual(plain(document.snapshot().nodes), oracle(text.slice(0, end), true, listen().options).nodes)
        take(document.sync(text.slice(0, end)))
      }
      at = end
    }
    take(document.finish())
    assert.deepEqual(calls, whole.calls, JSON.stringify(text))
    assert.equal(document.stats().rewrites, 0)
  }

  // A line that went on is another line, and a rewrite can ask again.
  const { calls, options } = listen()
  const { document, take } = follow(options)
  take(document.append("```context\ndoc-1"))
  take(document.finish())
  take(document.sync("```context\ndoc-12\n"))
  take(document.finish())
  take(document.sync("```context\ndoc-12\nno\n```"))
  assert.deepEqual(calls, ["doc-1", "doc-12", "no"])
  take(document.sync("New\n\n```context\ndoc-12\nno\n```"))
  assert.equal(document.stats().rewrites, 1)
  assert.equal(document.snapshot().withheld, 1)
})

test("a CR before half of a surrogate pair is not half of a line end", () => {
  for (const head of ["hello", "```\nhello", "```js\none\ntwo", "- item", "- ", "a | b\n--|--", "word ".repeat(300), "```context\ndoc-1", "```\n" + "x".repeat(1200)]) {
    // The same end after an edit before it: the CR waits in one text and shows in the other.
    const texts = [head + "\r", head + "\r\ud83d", head + "\r\ud83d\ude80", "Old\n\n" + head + "\r", "New\n\n" + head + "\r\ud83d", "Old\n\n" + head + "\r", "Old\n\n" + head + "\r\ud83d", "New\n\n" + head + "\r\ud83d", "New\n\n" + head + "\r\n"]
    const { document, take } = follow()
    for (const text of texts) {
      take(document.sync(text))
      assert.deepEqual(unkeyed(document.snapshot()), unkeyed(oracle(text, false)), JSON.stringify(text))
      assert.equal(document.stats().held, text.length - shownLength(text), JSON.stringify(text))
    }
    const pieces = follow()
    for (const text of texts.slice(0, 3)) {
      pieces.take(pieces.document.append(text.slice(pieces.document.stats().chars)))
      assert.deepEqual(plain(pieces.document.snapshot().nodes), oracle(text, false).nodes)
      assert.equal(pieces.document.stats().held, text.length - shownLength(text))
    }
  }
})

test("snapshots are frozen, lazy and stable, and an old one survives appends, a finish and a rewrite", () => {
  for (const part of ["| *a* | b |\n", "- item\n", "word **bold** ", "x = 1\n", "> quote `x`\n", "A :: B\n"]) {
    const head = { "| *a* | b |\n": "| A | B |\n|--|--|\n", "x = 1\n": "```js\n", "A :: B\n": "```options\n" }[part] ?? ""
    const document = createAnswerDocument()
    const old = []
    let text = head
    document.append(head)
    for (let i = 0; i < 120; i++) {
      if (i === 60) { old.push([document.snapshot(), text, false]); document.finish(); old.push([document.snapshot(), text, true]); document.sync(text += "") }
      if (i === 90) document.sync(text = "# New\n\n" + text)
      text += part
      document.append(part)
      // Read some of them late, and never read the rest.
      if (i % 7 === 0) old.push([document.snapshot(), text, false])
    }
    for (const [snapshot, was, finished] of old) {
      assert.deepEqual(plain(snapshot.nodes).map(({ key, ...node }) => node), oracle(was, finished).nodes.map(({ key, ...node }) => node))
      assert.equal(snapshot.nodes, snapshot.nodes)
      assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.nodes) && snapshot.nodes.every(Object.isFrozen))
    }
    const now = document.snapshot()
    assert.equal(now, document.snapshot())
    document.append("")
    assert.equal(document.snapshot(), now)
    const node = now.nodes.at(-1), values = node.block.rows ?? node.block.items ?? node.block.runs ?? node.block.options
    if (values) assert.throws(() => values.push(null), TypeError)
    if (values) assert.throws(() => { values[0].text = "x"; Object.assign(values[0], { 0: null }) }, TypeError)
  }
})

test("a change says only what the text added", () => {
  const shapes = {
    table: ["| A | B |\n|--|--|\n", "| **alpha** | beta |\n"], list: ["", "- An **item** with `code`\n"],
    paragraph: ["", "An **important** result with *more* evidence. "], plain: ["", "only ordinary words "], fence: ["```js\n", "  const value = 1\n"], quote: ["", "> An **item**\n"],
    open: ["A stray `tick and then ", "only ordinary words "], formula: ["Let \\(x = ", "a * b + c, "],
  }
  for (const [name, [head, part]] of Object.entries(shapes)) {
    const { document } = follow()
    const text = head + part.repeat(2000)
    let wire = 0
    let view = EMPTY
    for (let i = 0; i < text.length; i += 64) {
      const change = document.append(text.slice(i, i + 64))
      const json = JSON.stringify(change)
      if (i > 2000) assert.ok(json.length < 500, `${name}: ${json.slice(0, 600)}`)
      wire += json.length
      view = apply(view, JSON.parse(json))
    }
    assert.deepEqual(view, plain(document.snapshot()))
    assert.ok(wire < text.length * 8, `${name}: ${wire / text.length}`)
    assert.ok(document.stats().parsed < text.length * 3, `${name}: parsed ${document.stats().parsed / text.length}`)
  }
})

test("a growing cell or bold line reads the new text on both stream APIs", () => {
  // A star on a continuation line must not send the parser back to the first line.
  for (const label of ["Label", "Label".repeat(15)]) {
    const doc = createAnswerDocument(), stream = createAnswerMarkdownStream({ streaming: true })
    const text = "Intro\n" + `**${label}:** some words that follow\n`.repeat(180)
    for (const unit of text) { doc.append(unit); stream.append(unit) }
    for (const work of [doc.stats().parsed, stream.stats().reparsedChars]) assert.ok(work < 140000 + text.length * 40, `${label}: ${work}`)
    assert.deepEqual(stream.push(text), parseAnswerMarkdown(text, { streaming: true }))
    assert.deepEqual(plain(doc.snapshot().nodes), oracle(text, false, {}).nodes)
  }
  for (const head of ["a | b\n--|--\n| **one** | ", "**", "Earlier line\n**"]) {
    for (const options of [{}, { acceptReference: () => false }]) {
      const policy = { streaming: true, includeRanges: true, ...options }
      const stream = createAnswerMarkdownStream(policy)
      const { document, take } = follow(options)
      let text = head + "文".repeat(600)
      const step = (delta) => {
        take(document.append(delta))
        const { blocks } = stream.append(delta)
        const expected = parseAnswerMarkdown(text, policy)
        assert.deepEqual(blocks, expected)
        assert.deepEqual(blocks.map(b => b.range), expected.map(b => b.range))
        assert.deepEqual(plain(document.snapshot().nodes), oracle(text, false, options).nodes)
        assert.equal(document.stats().held, text.length - shownLength(text))
      }
      step(text)
      const ending = head.startsWith("a") ? " \\| `a|b`|| x |\r\n| new |" : "**:\r\nNext line"
      for (const unit of "文".repeat(256) + ending) {
        text += unit
        step(unit)
      }
      for (const work of [stream.stats().reparsedChars, document.stats().parsed]) assert.ok(work < text.length * 20, `${head}: ${work}`)
      take(document.finish())
      assert.deepEqual(document.snapshot().nodes, parseAnswerDocument(text, options).nodes)
    }
  }
})

test("a hidden destination is complete each time a document finishes or a stream changes mode", () => {
  const first = "[x](" + "a".repeat(508)
  const { document, take } = follow()
  const options = { streaming: true }
  const stream = createAnswerMarkdownStream(options)
  let text = ""

  for (const delta of [first, "b", "c", ")"]) {
    text += delta
    take(document.sync(text))
    options.streaming = true
    assert.deepEqual(stream.append(delta).blocks, parseAnswerMarkdown(text, options))
    assert.deepEqual(plain(document.snapshot().nodes), oracle(text, false, {}).nodes)

    take(document.finish())
    options.streaming = false
    assert.deepEqual(stream.append("").blocks, parseAnswerMarkdown(text, options))
    assert.deepEqual(document.snapshot().nodes, parseAnswerDocument(text).nodes)
  }
})

test("a closer rewinds the provisional runs without changing unread snapshots", () => {
  // Unlike a document, a v1 stream has no formula opener at a dollar sign.
  const code = "`echo " + "$A ".repeat(2048)
  const shell = createAnswerMarkdownStream({ streaming: true })
  for (const unit of code) shell.append(unit)
  assert.ok(shell.stats().reparsedChars < 160000)
  assert.deepEqual(shell.append("`").blocks, parseAnswerMarkdown(code + "`", { streaming: true }))

  // Each new line makes the previous star literal. Keep the lookbehind, not the whole quote.
  const quote = "p " + "\n> *".repeat(1000)
  const document = createAnswerDocument(), stream = createAnswerMarkdownStream({ streaming: true })
  for (const unit of quote) { document.append(unit); stream.append(unit) }
  assert.deepEqual(stream.push(quote), parseAnswerMarkdown(quote, { streaming: true }))
  assert.deepEqual(plain(document.snapshot().nodes), oracle(quote, false, {}).nodes)
  for (const work of [document.stats().parsed, stream.stats().reparsedChars]) assert.ok(work < 180000, `quote: ${work}`)

  const lead = "Earlier `text` and **more**. ".repeat(24)
  for (const [head, repeated, last] of [
    [lead + "`", "a*a*", "`"], [lead + "[", "a*a*", "](url)"], [lead + "*", "`x` ", "*"],
    [lead + "`a [b ", "*c* ", "](url)`"], [lead + "`a [b ", "*c* ", "`](url)"],
    [lead + "\n**", "`x` ", "**:\n"], [lead + "[a](", "url[1]/", "\\)end)"],
    ["# **", "word ", "**\r\n"], ["- start\n  - ", "word ", "| b\n--|--\n"], ["1. one\n  2. `", "a*a*", "`\n"],
  ]) {
    const doc = createAnswerDocument(), stream = createAnswerMarkdownStream({ streaming: true })
    let text = head
    doc.append(head)
    stream.append(head)
    const pending = []
    const step = (delta) => {
      text += delta
      doc.append(delta)
      return stream.append(delta)
    }
    for (let i = 0; i < 320; i++) {
      const update = step(repeated)
      if (i === 96 || i === 319) pending.push([text, doc.snapshot(), update])
    }
    for (const work of [doc.stats().parsed, stream.stats().reparsedChars]) assert.ok(work < 60000, `${head.slice(-10)}: ${work}`)
    for (const unit of last) {
      const update = step(unit)
      pending.push([text, doc.snapshot(), update])
    }
    doc.finish()
    assert.deepEqual(doc.snapshot().nodes, parseAnswerDocument(text).nodes)
    for (const [prefix, snapshot, update] of pending) {
      assert.deepEqual(plain(snapshot.nodes), oracle(prefix, false, {}).nodes)
      assert.deepEqual(update.blocks, parseAnswerMarkdown(prefix, { streaming: true }))
    }
  }
})

test("an open row is read again for small pieces, but the cost does not grow with the answer", () => {
  const cost = (count, step) => {
    const row = `| ${"cell text here | ".repeat(8)}\n`
    const text = `|${" A |".repeat(8)}\n|${" -- |".repeat(8)}\n${row.repeat(count)}`
    const document = createAnswerDocument()
    for (let i = 0; i < text.length; i += step) document.append(text.slice(i, i + step))
    const ratio = document.stats().parsed / text.length
    assert.ok(ratio < (row.length / step) * 0.6 + 3, `${step}: ${ratio}`)
    return ratio
  }
  for (const step of [1, 8, 64]) assert.ok(cost(400, step) < cost(100, step) * 1.1)
})

test("rows, items and nodes that did not change keep their object", () => {
  const document = createAnswerDocument()
  document.append("Intro\n\n| A | B |\n|--|--|\n" + "| 1 | 2 |\n".repeat(500))
  const [intro, table] = document.snapshot().nodes
  document.append("| 3 | 4 |\n")
  const next = document.snapshot().nodes
  assert.equal(next[0], intro)
  table.block.rows.forEach((row, i) => assert.equal(next[1].block.rows[i], row))

  // The texts share "Paragraph " before the removed one, so its place is read again: that node keeps its key, not its object.
  const paragraphs = Array.from({ length: 1000 }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n\n"
  for (const [edit, kept, ops] of [[(t) => "New\n\n" + t, 1000, 1], [(t) => t.replace("Paragraph 0\n", "Changed\n"), 999, 1], [(t) => t.replace("Paragraph 999", "Changed"), 999, 1], [(t) => t.replace("Paragraph 5\n\n", ""), 998, 1]]) {
    const list = createAnswerDocument()
    list.append(paragraphs)
    const before = new Set(list.snapshot().nodes)
    assert.equal(list.sync(edit(paragraphs)).ops.length, ops)
    assert.equal(list.snapshot().nodes.filter((node) => before.has(node)).length, kept)
  }
})

test("100 interleaved documents share no state", () => {
  const texts = Array.from({ length: 100 }, (_, i) => long(makeText(i), i))
  const documents = texts.map(() => follow())
  for (let at = 0; at < Math.max(...texts.map((text) => text.length)); at += 64) {
    texts.forEach((text, i) => { if (at < text.length) documents[i].take(documents[i].document.append(text.slice(at, at + 64))) })
  }
  documents.forEach(({ document, take }, i) => {
    take(document.finish())
    const { withheld, nodes } = plain(document.snapshot())
    assert.deepEqual({ withheld, nodes }, oracle(wellFormed(texts[i]), true))
  })
})

test("blocks do not vanish while text arrives, and change their type at most once", () => {
  const lists = "- One\n- Two\n\n1. One\n2. Two\n\n"
  const text = lists + CASES.filter(({ name }) => !["partly-rejected-fence", "chart-ignores-a-partial-closer"].includes(name)).map(({ markdown }) => markdown).join("\n\n") + "\n\n" +
    '```insights\n[{"label":"A","value":"1"}]\n```\n\n```options\nGo :: Go now\n```\n'
  const document = createAnswerDocument()
  const types = new Map(), changes = new Map()
  for (const unit of text) {
    document.append(unit)
    const nodes = document.snapshot().nodes
    const keys = new Set(nodes.map(({ key }) => key))
    for (const key of types.keys()) assert.ok(keys.has(key), `node ${key} vanished after ${JSON.stringify(unit)}`)
    for (const { key, block } of nodes) {
      if (types.has(key) && types.get(key) !== block.type) changes.set(key, (changes.get(key) ?? 0) + 1)
      types.set(key, block.type)
    }
  }
  assert.ok(Math.max(0, ...changes.values()) <= 1)
})

test("a row of a table without outer pipes waits for its first pipe, and no block vanishes from such texts", () => {
  /** Sends the pieces of `text`. No node may vanish, and none may change its type twice. */
  const watch = (text, step) => {
    const document = createAnswerDocument()
    let before = new Map()
    const changed = new Set()
    for (let i = 0; i < text.length; i += step) {
      document.append(text.slice(i, i + step))
      const now = new Map(document.snapshot().nodes.map(({ key, block }) => [key, block.type]))
      for (const [key, type] of before) {
        assert.ok(now.has(key), `node ${key} vanished: ${JSON.stringify(text.slice(0, i + step))}`)
        if (now.get(key) !== type) assert.ok(!changed.has(key) && changed.add(key), `two types: ${JSON.stringify(text.slice(0, i + step))}`)
      }
      before = now
    }
    return document.snapshot().nodes
  }
  const table = "Day | Rain\n--- | ---\n" + Array.from({ length: 100 }, (_, i) => `Row ${i} | value ${i}\n`).join("")
  for (const step of [1, 3, 4, 8, 16]) {
    const nodes = watch(table, step)
    assert.equal(nodes.length, 1)
    assert.equal(nodes[0].block.rows.length, 100)
  }
  // The generated answers have tables with and without outer pipes.
  const answers = generateDocumentInputs({ count: 1600, seed: 5 }).filter((_, i) => i % 4 === 0).map(({ markdown }) => markdown)
  assert.ok(answers.filter((text) => /^A \| B$/m.test(text)).length > 50)
  for (const text of answers) watch(text, 1)

  // Text directly below a table waits for its first line end, or for `finish`. The next lines arrive as usual.
  const { document, take } = follow()
  take(document.append(table + "Note"))
  assert.equal(document.stats().held, 4)
  take(document.append(" for you\nand"))
  assert.deepEqual(plain(document.snapshot().nodes[1].block), { type: "p", runs: [{ text: "Note for you and" }] })
  take(document.sync(table + "Note"))
  take(document.finish())
  assert.deepEqual(plain(document.snapshot().nodes[1].block), { type: "p", runs: [{ text: "Note" }] })
})

test("the receiver takes every block that a document makes: deep chart kinds, and host blocks with keys that have no value", () => {
  const source = (depth) => `{"title":"T","kind":${"[".repeat(depth)}"bar"${"]".repeat(depth)},"labels":["A"],"series":[{"label":"S","values":[1]}]}`
  const customFences = { plot: (body) => ({ type: "chart", ...JSON.parse(body) }) }
  const received = (text, options) => {
    const document = createAnswerDocument(options)
    const change = document.append(text)
    const view = applyAnswerChange(emptyAnswerSnapshot, change)
    assert.deepEqual(plain(view), plain(document.snapshot()))
    assert.deepEqual(applyAnswerChange(emptyAnswerSnapshot, plain(change)), plain(document.snapshot()))
    return view.nodes[0].block
  }
  for (const [depth, type] of [[1, "chart"], [500, "chart"], [501, "code"], [513, "code"], [1000, "code"]]) {
    assert.equal(received(`\`\`\`chart\n${source(depth)}\n\`\`\`\n`).type, type, `${depth}`)
    const block = received(`\`\`\`plot\n${source(depth)}\n\`\`\`\n`, { customFences })
    assert.equal(block.type, type, `fence parser, ${depth}`)
    if (type === "code") assert.equal(block.text, source(depth))
    // The functions of 0.1.0 have no such limit.
    assert.equal(parseAnswerMarkdown(`\`\`\`chart\n${source(depth)}\n\`\`\``)[0].type, "chart")
    assert.ok(validateAnswerBlocks([{ type: "chart", ...parseAnswerChart(source(depth)) }]).valid)
  }

  const none = undefined
  const run = { text: "ok", extra: none, bold: none }
  for (const block of [
    { type: "p", runs: [run], extra: none }, { type: "quote", runs: [run] }, { type: "heading", level: 1, runs: [run] },
    { type: "list", ordered: none, items: [[run]], extra: none }, { type: "table", header: [[run]], rows: [[[run]]] },
    { type: "code", text: "x", lang: none, extra: none }, { type: "divider", extra: none },
    { type: "options", prompt: none, options: [{ label: "a", prompt: "b", icon: none, extra: none }] },
    { type: "insights", items: [{ label: "a", value: "b", action: { label: "x", href: "y", extra: none }, extra: none }] },
    { type: "tools", items: [{ tool: "a", target: none, extra: none }] }, { type: "context", refs: ["a"], extra: none },
    { type: "chart", title: "T", kind: "bar", labels: ["A"], series: [{ label: "S", values: [1], extra: none }] },
  ]) {
    assert.ok(validateAnswerBlocks([block]).valid)
    assert.deepEqual(plain(received("```own\n```\n", { customFences: { own: () => block } })), plain(block))
  }
})

test("every short string of formula and style markers gives the full grammar, one marker at a time", () => {
  const tokens = ["a", " ", "*", "**", "`", "[", "](", ")", "\\(", "\\)", "$$", "$", "\\"]
  const lead = "plain words ".repeat(43).slice(0, 511) + " "
  const check = (most, letters, lead) => {
    for (let length = 1; length <= most; length++) {
      for (let n = 0; n < letters.length ** length; n++) {
        const parts = []
        for (let i = 0, v = n; i < length; i++, v = Math.floor(v / letters.length)) parts.push(letters[v % letters.length])
        const text = lead + parts.join("")
        const document = createAnswerDocument()
        document.append(lead)
        for (const part of parts) document.append(part)
        const nodes = JSON.stringify(document.snapshot().nodes)
        if (nodes !== JSON.stringify(read(text, false).nodes)) assert.deepEqual(plain(document.snapshot().nodes), oracle(text, false).nodes, JSON.stringify(parts))
        document.finish()
        if (JSON.stringify(document.snapshot().nodes) !== JSON.stringify(read(text, true).nodes)) assert.deepEqual(plain(document.snapshot().nodes), oracle(text, true).nodes, JSON.stringify(parts))
      }
    }
  }
  check(3, tokens, lead)
  check(5, ["a", "**", "*", "\\(", "\\)"], lead)
  for (const opener of ["\\(", "$$", "*", "`", "["]) check(2, tokens, lead + opener + "ordinary words ".repeat(6))
})

test("a separator line too long to hold gives the full grammar while it is open", () => {
  for (const head of ["text\n- a | b\n", "text\n# a | b\n", "- one\n- a | b\n", "1. one\n- a | b\n", "text\na | b\n", "> quote\na | b\n"]) {
    for (const end of ["x\nmore\n", "\n| 1 | 2 |\n"]) {
      const { document, take } = follow()
      let text = ""
      for (const part of [head, "--|" + "-".repeat(1100), end]) {
        text += part
        take(document.append(part))
        assert.deepEqual(plain(document.snapshot().nodes), oracle(text, false).nodes, JSON.stringify(head))
      }
    }
  }
})

test("nodes depend on the text and not on its pieces, also after long text that the engine only adds to a run", () => {
  const plainText = "ordinary words ".repeat(30)
  for (const pieces of [
    ["a".repeat(506) + "[`]`]("], ["a".repeat(512) + "[`]`", "]("], ["a".repeat(512) + "[$$]$$", "]("],
    ["a".repeat(506) + "*[[](*", ")"],
    ["a".repeat(512) + "*[*](r)*", "$$ $$*$$[x](h)*"],
    ["a".repeat(512) + "***" + plainText + "\\[[a]((*\\[)", ")"],
    ["word ".repeat(200) + "`[](]`[a](", plainText, plainText + ")"], ["word ".repeat(200) + "*x [a](", plainText, "*"], ["word ".repeat(200) + "**[a", plainText, "](b)** c"],
    ["> " + "word ".repeat(120), "[(", plainText, "$$$", "](", "](b)"], ["$$", "a *b " + "c ".repeat(60) + "\n" + "-".repeat(1025), "*\n\n"], ["\\(", "a *b " + "c ".repeat(60) + "\n- i", "*\n", "d* \\)"], ["word \\(a *b " + plainText, "\n- ", "\n"],
  ]) {
    const { document, take } = follow()
    let text = ""
    for (const piece of pieces) {
      text += piece
      take(document.append(piece))
      assert.deepEqual(plain(document.snapshot().nodes), oracle(text, false).nodes, JSON.stringify(pieces))
    }
    take(document.finish())
    assert.deepEqual(plain(document.snapshot().nodes), oracle(text, true).nodes)
  }
})

test("random markers around long ordinary text give the full grammar in the document and in the stream", () => {
  const long = "ordinary words that go on for a while without any marker in them at all, "
  const tokens = ["a", "x", " ", "*", "*", "**", "***", "`", "``", "`[`", "`[](]`", "[", "]", "](", "[a](", "](b)", "(", ")", "[]", "\\", "\\\\", "\\(", "\\(", "\\)", "\\[", "\\]", "$", "$$", "$$", "$$$", "x*y",
    long, long, long, long, "\n", "\n> ", "\n- ", "\n-", "\n1", "\n1. ", "\n# ", "\n**b**", "\n|", "|", "\n---", "\n--|--", "\r", "🚀", "\ud83d", "ref:"]
  for (let i = 0; i < 2500; i++) {
    const options = { streaming: rand() < 0.7 }
    const stream = createAnswerMarkdownStream(options), document = createAnswerDocument()
    let text = pick(["word ".repeat(120), "> " + "word ".repeat(120), "", "- " + "word ".repeat(20)])
    const pieces = [text]
    stream.append(text)
    document.append(text)
    for (let k = 0; k < 12; k++) {
      const piece = pick(tokens) + (rand() < 0.4 ? pick(tokens) : "")
      pieces.push(piece)
      text += piece
      if (JSON.stringify(stream.append(piece).blocks) !== JSON.stringify(parseAnswerMarkdown(text, options))) assert.fail(`stream ${JSON.stringify(pieces)}`)
      document.append(piece)
      if (JSON.stringify(document.snapshot().nodes) !== JSON.stringify(read(text, false).nodes)) assert.fail(`document ${JSON.stringify(pieces)}`)
    }
  }
})

test("a cut in long inline text changes nothing: links and styles with stars inside, open labels, addresses and formulas", () => {
  const cases = JSON.parse(readFileSync("Tests/AnswerMarkdownTests/cut-cases.json", "utf8"))
  const starts = ["", "\n", "**", "*", "[", "`", "**x** ", "\n**[", "\n**[x](", "**[a](b*c)**", "](", "\\("]
  const parts = [
    "a", "b ", " ", "\n", "*", "*", "**", "**", "***", "`", "`x`", "[", "[", "]", "(", ")", "](", "](", "[a](b)",
    "**[a](b)**", "**[a*b](c)**", "**[a](b*c)**", "*[a](b*c)*", "***[a](b*c)***", "*[a](b)*", "***b***",
    "**b** ", "\\", "$$", "$", "\\(x\\)", "\\(", "https://a.b ", "(https://a.b/c).", "é", "文", ":", "[1]", "[]",
    "[a](b(c)*d)",
  ]
  const long = "word ".repeat(120)
  const modes = [{ streaming: true }, { streaming: true, extendedMarkdown: true }]
  const check = (name, text, size, first) => {
    const document = createAnswerDocument()
    const streams = modes.map((options) => createAnswerMarkdownStream(options))
    for (let at = 0, next = first; at < text.length; at = next, next += size) {
      const delta = text.slice(at, next)
      const shown = text.slice(0, next)
      document.append(delta)
      assert.deepEqual(plain(document.snapshot().nodes), plain(read(shown, false).nodes), `${name}, pieces of ${size}, at ${next}`)
      streams.forEach((stream, i) => assert.deepEqual(plain(stream.append(delta).blocks), plain(parseAnswerMarkdown(shown, modes[i])), `${name}, stream ${i}, at ${next}`))
    }
    document.finish()
    assert.deepEqual(plain(document.snapshot().nodes), plain(parseAnswerDocument(text).nodes), `${name}, pieces of ${size}, finished`)
    return document.snapshot().nodes
  }
  for (const { name, text, types } of cases) {
    for (const size of [1, 2, 3, 7, 16, 64]) {
      assert.deepEqual(check(name, long + text, size, long.length - 9).map((node) => node.block.type), types, name)
      check(`${name}, in an item`, "- " + long + text, size, long.length)
    }
    check(name, long + text, 1, 1)
  }
  const pick = (list, value) => list[value % list.length]
  let seed = 20261230
  const next = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 8
  for (let round = 0; round < 1200; round++) {
    let text = round % 3 ? long + pick(starts, next()) : pick(starts, next()) + long
    for (let i = 2 + (next() % 12); i > 0; i--) text += pick(parts, next())
    const size = 1 + (next() % 5)
    check(`round ${round}: ${JSON.stringify(text.slice(-90))}`, text, size, long.length - 9)
  }
})
