import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import * as api from "./dist/answer-markdown.js"
import { applyAnswerBlockPatches, createAnswerMarkdownStream, parseAnswerMarkdown } from "./dist/index.js"

const FENCES = JSON.parse(readFileSync("Tests/AnswerMarkdownTests/fence-cases.json", "utf8"))
const plain = (value) => JSON.parse(JSON.stringify(value))
const grow = (stream, text, size, method = "append") => {
  let result
  for (let i = 0; i < text.length; i += size) result = method === "append" ? stream.append(text.slice(i, i + size)) : method === "callable" ? stream(text.slice(0, i + size)) : stream[method](text.slice(0, i + size))
  return result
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

test("the module exports the same names as 0.1.0", () => {
  assert.deepEqual(Object.keys(api).sort(), ["applyAnswerBlockPatches", "createAnswerMarkdownStream", "parseAnswerMarkdown"])
})

test("a fence closes on a line of backticks at least as long as its opener; legacyFences keeps the old rule", () => {
  assert.equal(FENCES.length, 11)
  for (const { name, markdown, streaming, blocks, legacyBlocks } of FENCES) {
    for (const [expected, legacyFences] of [[blocks, false], [legacyBlocks, true]]) {
      const options = { streaming, legacyFences }
      assert.deepEqual(plain(parseAnswerMarkdown(markdown, options)), expected, name)
      for (const lead of ["", "word ".repeat(110) + "\n\n"]) {
        const stream = createAnswerMarkdownStream(options)
        stream.append(lead)
        assert.deepEqual(plain(grow(stream, markdown, 1).blocks).slice(lead ? 1 : 0), expected, name)
      }
    }
  }
})

test("every letter, mark, number and symbol before a star keeps the star literal", () => {
  const word = new RegExp("\\p{L}|\\p{M}|\\p{N}|\\p{So}|\\p{Sk}|\\u200d", "v")
  let checked = 0
  for (let code = 0x80; code < 0x110000; code++) {
    if (code >= 0xd800 && code < 0xe000) continue
    const char = String.fromCodePoint(code)
    if (!word.test(char)) continue
    checked++
    const runs = parseAnswerMarkdown(`x ${char}*bar`, { streaming: true })[0].runs
    if (runs.length !== 1) assert.fail(`U+${code.toString(16)} gained italic text`)
  }
  assert.ok(checked > 100_000)
  assert.equal(parseAnswerMarkdown("x (*bar", { streaming: true })[0].runs.length, 2)
  assert.equal(parseAnswerMarkdown("x \ude80*bar", { streaming: true })[0].runs.length, 2, "half a pair is not a word")
})

const PROSE = "An **important** result with *more* evidence and `code`. "
const ITEM = "- An **item** with `code`\n"
const POLICY = { acceptReference: (id) => id.startsWith("doc-"), customFences: { box: () => null } }
const SHAPES = {
  paragraph: ["", PROSE], table: ["| A | B |\n| -- | -- |\n", "| **alpha** | beta |\n"], list: ["", ITEM], quote: ["", "> An **item** with `code`\n"], fence: ["```js\n", "  const value = 1\n"],
  "label, then list": ["Main points:\n", ITEM], "items with a second line": ["", "- An **item**\n  with `detail` here\n"], citation: ["See [1] for data. ", PROSE], star: ["The area is 5 * 3 m. ", PROSE],
  pipe: ["Use a | b here. ", PROSE], "blank quote line": ["> First.\n>\n", "> An **item** with `code`\n"], "stray backtick, then plain text": ["A stray ` here, ", "only ordinary words "],
  "four backticks": ["````md\n", "```js\nx\n```\n"], options: ["```options\n", "Go :: Go now :: why\n"], tools: ["```tools\n", "search :: x\n"], insights: ["```insights\n", "Users :: 12 :: more\n"],
  "insights as JSON": ["```insights\n[", '{"label":"A","value":"1"},\n'], chart: ['```chart\n{"title":"T","kind":"bar","labels":["a"],"series":[', '{"label":"s","values":[1]},\n'], context: ["```context\n", "doc-1\nno\n"],
}

test("ordinary answers cost what the new text costs, with and without a host policy, for deltas and for full text", () => {
  for (const [name, [head, part]] of Object.entries(SHAPES)) {
    const text = head + part.repeat(Math.ceil(65536 / part.length))
    for (const options of [{ streaming: true }, { streaming: true, ...POLICY }]) {
      for (const method of ["append", "diff"]) {
        const stream = createAnswerMarkdownStream(options)
        const { blocks } = grow(stream, text, 64, method)
        assert.deepEqual(blocks, parseAnswerMarkdown(text, options), name)
        const { reparsedChars, totalChars, invalidations } = stream.stats()
        assert.ok(reparsedChars < 3 * totalChars, `${name}, ${method}: ${reparsedChars / totalChars}`)
        assert.equal(invalidations, 0)
      }
    }
  }
})

test("push and the callable resume text that only grew, and share or copy blocks as before", () => {
  const text = SHAPES.table[0] + SHAPES.table[1].repeat(1500)
  for (const method of ["push", "callable"]) {
    const stream = createAnswerMarkdownStream({ streaming: true })
    assert.deepEqual(grow(stream, text, 512, method), parseAnswerMarkdown(text, { streaming: true }))
    assert.ok(stream.stats().reparsedChars < 2 * text.length)
  }
  const stream = createAnswerMarkdownStream({ streaming: true })
  const first = stream.push(text), copy = stream(text + "| 1 |")
  copy[0].rows[0][0][0].text = "changed"
  assert.equal(stream.push(text + "| 1 |")[0].rows[0], first[0].rows[0])
  assert.equal(first[0].rows[0][0][0].text, "alpha")
})

test("a long context fence asks the host at most twice for each ID", () => {
  const calls = new Map()
  const acceptReference = (id) => { calls.set(id, (calls.get(id) ?? 0) + 1); return true }
  const ids = Array.from({ length: 2000 }, (_, i) => `doc-${String(i).padStart(5, "0")}`)
  const text = "Sources:\n\n```context\n" + ids.join("\n") + "\n```\nDone"
  const stream = createAnswerMarkdownStream({ streaming: true, acceptReference })
  assert.deepEqual(grow(stream, text, 64).blocks[1], { type: "context", refs: ids })
  for (const id of ids) assert.ok(calls.get(id) <= 2, `${id}: ${calls.get(id)}`)
})

test("one update asks the host at most once about each ID and each fence, wherever the text ends", () => {
  let calls = []
  const options = {
    streaming: true, acceptReference(id) { calls.push(id); return !id.endsWith("7") },
    customFences: { box(body) { calls.push(body); return { type: "quote", runs: [{ text: body.slice(0, 9) }] } }, none(body) { calls.push(body); return null } },
  }
  const ids = Array.from({ length: 100 }, (_, i) => `doc-${i}`).join("\n")
  for (const legacyFences of [false, true]) {
    for (const lead of ["", "Intro\n\n", "Intro\n", "- item\n", "| A | B |\n|--|--|\n| 1 | 2 |\n", "word ".repeat(200) + "\n", "> quote\n"]) {
      for (const body of [`context\n${ids}`, "context\ndoc-1\ndoc-7", `box\n${"a".repeat(600)}`, "box\nshort", `none\n${"b\n".repeat(400)}`]) {
        for (const end of ["", "\n", "\n```", "\n````", "\n```  \n", "\n```\nAfter"]) {
          const text = `${lead}\`\`\`${body}${end}`
          for (const make of [(stream) => stream.append(text), (stream) => stream.diff(text), (stream) => { stream.append("Old\n\nword"); calls = []; return stream.diff(text) },
            (stream) => { stream.append(lead + "```"); calls = []; return stream.diff(text) }]) {
            const stream = createAnswerMarkdownStream({ ...options, legacyFences })
            calls = []
            const { blocks } = make(stream)
            assert.equal(new Set(calls).size, calls.length, JSON.stringify(text.slice(-80)))
            assert.deepEqual(blocks, parseAnswerMarkdown(text, { ...options, legacyFences }))
            assert.deepEqual(stream.append("\nx").blocks, parseAnswerMarkdown(text + "\nx", { ...options, legacyFences }))
          }
        }
      }
    }
  }
})

test("a throwing policy leaves the stream as it was, also inside a long fence", () => {
  let failing = false
  const stream = createAnswerMarkdownStream({ streaming: true, acceptReference: () => { if (failing) throw new Error("offline"); return true } })
  let text = "```context\n" + "doc-1\n".repeat(200)
  const visible = applyAnswerBlockPatches([], stream.append(text).patches)
  // A patch with a value missing throws and leaves the blocks as they were.
  for (const block of [null, { type: "p" }, { type: "list", items: [null] }, { type: "table", header: [], rows: [null] }, { type: "context" }]) {
    const count = visible.length
    assert.throws(() => applyAnswerBlockPatches(visible, [{ op: "append", index: count, block }]), TypeError)
    assert.equal(visible.length, count)
  }
  const before = stream.stats()
  failing = true
  for (let i = 0; i < 3; i++) assert.throws(() => stream.append("doc-2\ndoc-3\n"), /offline/)
  assert.deepEqual(stream.stats(), before)
  failing = false
  applyAnswerBlockPatches(visible, stream.append("doc-4\n").patches)
  text += "doc-4\n"
  assert.deepEqual(visible, parseAnswerMarkdown(text, { acceptReference: () => true }))
})

test("an edit keeps the objects of blocks that did not change, and patches stay minimal", () => {
  const text = Array.from({ length: 1000 }, (_, i) => `Paragraph ${i}`).join("\n\n") + "\n\n"
  for (const [edit, kept, patches] of [[(t) => t + "More", 1000, 1], [(t) => t.replace("Paragraph 999", "Changed"), 999, 1], [(t) => t.replace("Paragraph 0\n", "Changed\n"), 999, 1], [(t) => "New\n\n" + t, 1000, 1001]]) {
    const stream = createAnswerMarkdownStream({ streaming: true })
    const before = new Set(stream.push(text)), visible = applyAnswerBlockPatches([], stream.append("").patches.concat([...before].map((block, index) => ({ op: "append", index, block }))))
    const update = stream.diff(edit(text))
    assert.equal(update.blocks.filter((block) => before.has(block)).length, kept)
    assert.equal(update.patches.length, patches)
    assert.deepEqual(applyAnswerBlockPatches(visible, update.patches), parseAnswerMarkdown(edit(text)))
    assert.ok(stream.stats().reparsedChars < text.length * 1.1 + 10_000)
  }
})

test("every short string of inline characters gives the full parse at every split after a long prefix", () => {
  const letters = ["a", " ", "*", "`", "[", "]", "(", ")", "\\"]
  const lead = "plain words ".repeat(43).slice(0, 511) + " "
  // The longer leads end inside an opener that nothing closes, where the engine only extends the last run.
  const leads = [[lead, 5], ...["`", "*", "**", "[", "[a](", "x\\"].map((opener) => [lead + opener + "ordinary words ".repeat(6), 3])]
  const check = (stream, text, lead) => {
    const { blocks } = stream
    const expected = parseAnswerMarkdown(lead + text, { streaming: true })
    if (JSON.stringify(blocks) !== JSON.stringify(expected)) assert.deepEqual(blocks, expected, JSON.stringify(text))
  }
  // Longer strings that once differed, one unit at a time and at every single cut.
  for (const text of ["[]****", "a[b]***", "``a`[", "a*a[](a*a", "it*a--[b](x*y"]) {
    const units = createAnswerMarkdownStream({ streaming: true })
    units.append(lead)
    for (let i = 0; i < text.length; i++) {
      check(units.append(text[i]), text.slice(0, i + 1), lead)
      const stream = createAnswerMarkdownStream({ streaming: true })
      stream.append(lead + text.slice(0, i))
      check(stream.append(text.slice(i)), text, lead)
      const three = createAnswerMarkdownStream({ streaming: true })
      three.append(lead)
      three.append(text.slice(0, i + 1))
      check(three.append(text.slice(i + 1)), text, lead)
    }
  }
  for (const [lead, most] of leads) {
    for (let length = 1; length <= most; length++) {
      for (let n = 0; n < letters.length ** length; n++) {
        let text = ""
        for (let i = 0, v = n; i < length; i++, v = Math.floor(v / letters.length)) text = letters[v % letters.length] + text
        // Bit i of `cuts` cuts after unit i. The longest strings run one unit at a time, whole, and at one middle cut.
        const all = 1 << (length - 1)
        for (const cuts of length < 5 ? Array.from({ length: all }, (_, i) => i) : [all - 1, 0, 1 << (n % 4)]) {
          const stream = createAnswerMarkdownStream({ streaming: true })
          stream.append(lead)
          let from = 0, update
          for (let i = 0; i < length; i++) if (i === length - 1 || cuts & (1 << i)) { update = stream.append(text.slice(from, i + 1)); from = i + 1 }
          check(update, text, lead)
        }
      }
    }
  }
})

test("a list item above an unfinished separator can still be an item", () => {
  for (const lead of ["- one\n", "- one\n".repeat(120)]) for (const [head, end] of [["- a | b\n--|--", ".x\nmore\n"], ["- a | b\n--|--", "\n| 1 | 2 |\n"], ["1. a | b\n--|--", ".x\n"]]) {
    const stream = createAnswerMarkdownStream({ streaming: true })
    let text = lead
    stream.append(lead)
    for (const unit of head + end) {
      text += unit
      assert.deepEqual(stream.append(unit).blocks, parseAnswerMarkdown(text, { streaming: true }), JSON.stringify(text.slice(-30)))
    }
    assert.deepEqual(stream.diff(lead + head).blocks, parseAnswerMarkdown(lead + head, { streaming: true }))
    assert.deepEqual(stream.diff(lead + head + ".y").blocks, parseAnswerMarkdown(lead + head + ".y", { streaming: true }))
  }
})

test("a paragraph whose lines together are one bold line is a heading, whatever follows it", () => {
  for (const next of ["```tools\n" + "search :: x\n".repeat(60), "\n" + "word ".repeat(120), "- item\n".repeat(80), "word ".repeat(120)]) {
    for (const head of ["**bold\nline**\n", "**bold\nline\n**\n", "**bold\nline** :\n", "**bold\nline**:\n"]) {
      const text = head + next, expected = parseAnswerMarkdown(text, { streaming: true })
      for (const size of [text.length, 7]) assert.deepEqual(grow(createAnswerMarkdownStream({ streaming: true }), text, size).blocks, expected, JSON.stringify(head))
      const stream = createAnswerMarkdownStream({ streaming: true })
      stream.append(text)
      assert.deepEqual(stream.append("more").blocks, parseAnswerMarkdown(text + "more", { streaming: true }))
    }
  }
})

test("an edit after a throwing policy uses no place that the failed update found", () => {
  const stream = createAnswerMarkdownStream({ streaming: true, acceptReference: (id) => { if (id === "doc-bad") throw new Error("offline"); return true } })
  stream.append("| a | b |\n-")
  assert.throws(() => stream.append(" item\n```context\ndoc-bad\n```\n"), /offline/)
  assert.deepEqual(stream.diff("X\n\n-").blocks, parseAnswerMarkdown("X\n\n-", { streaming: true }))
})

test("random calls agree with a full parse for both fence rules", () => {
  const rand = mulberry32(77), pick = (list) => list[Math.floor(rand() * list.length)]
  const atoms = ["*", "**", "`", "```", "````", "```js\n", "```chart\n", "```options\n", "```insights\n", "```tools\n", "```context\n", "```box\n", "[", "](", ")", "\\", " ", "\n", "\n", "\n\n", "\r\n", "\r", "|", "a | b", "> ", ">", "- ", "1. ", "# ", "#", "a", "word ", "🚀", "\ud83d", "\u2028", "::", "--", "\n--|--\n", "---", "doc-1\n", "{}", "[]", "**b**\n", "ordinary words that go on for a while without any marker in them at all, "]
  for (let i = 0; i < 4000; i++) {
    const options = { streaming: rand() < 0.7, includeRanges: rand() < 0.4, legacyFences: rand() < 0.3, ...(rand() < 0.3 ? POLICY : {}) }
    const [head, part] = pick(Object.values(SHAPES))
    let text = (head + part.repeat(40)).slice(0, Math.floor(rand() * 900))
    const stream = createAnswerMarkdownStream(options)
    const visible = applyAnswerBlockPatches([], stream.append(text).patches)
    for (let k = 0; k < 8; k++) {
      let update
      if (rand() < 0.8) {
        const delta = pick(atoms) + pick(atoms)
        text += delta
        update = stream.append(delta)
      } else {
        const at = Math.floor(rand() * text.length)
        text = pick([text.slice(0, at), text.slice(0, at) + pick(atoms) + text.slice(at), text.slice(0, at) + text.slice(at + 9), pick(atoms) + text])
        update = stream.diff(text)
      }
      applyAnswerBlockPatches(visible, update.patches)
      const expected = parseAnswerMarkdown(text, options)
      assert.deepEqual(visible, expected, JSON.stringify(text))
      assert.deepEqual(visible.map(({ range }) => range), expected.map(({ range }) => range), JSON.stringify(text))
      assert.deepEqual(update.blocks, expected)
    }
  }
})

test("one-character deltas do not keep a string node for each character", () => {
  const text = "```js\n" + "  const value = 123;\n".repeat(10_000)
  setFlagsFromString("--expose-gc")
  const gc = runInNewContext("gc")
  const heap = () => { gc(); gc(); return process.memoryUsage().heapUsed }
  const kept = (size) => { const before = heap(), stream = createAnswerMarkdownStream({ streaming: true }); grow(stream, text, size); const after = heap(); return stream.stats().totalChars && after - before }
  kept(4096)
  const large = kept(4096), small = kept(1)
  assert.ok(small < large * 3 + 1e6, `${small} bytes against ${large}`)
})
