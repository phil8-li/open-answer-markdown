import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import * as api from "@phil8-li/open-answer-markdown"
import blockSchema from "@phil8-li/open-answer-markdown/schema/v1" with { type: "json" }
import changeSchema from "@phil8-li/open-answer-markdown/schema/change-v1" with { type: "json" }
import changeSchemaV2 from "@phil8-li/open-answer-markdown/schema/change-v2" with { type: "json" }
import { readAnswerNodes } from "./dist/answer-document.js"
import { generateParityCorpus } from "./scripts/generate-corpus.mjs"

const { applyAnswerChange, createAnswerDocument, emptyAnswerSnapshot, parseAnswerDocument } = api
const read = (name) => JSON.parse(readFileSync(new URL(`Tests/AnswerMarkdownTests/${name}.json`, import.meta.url), "utf8"))
const wire = (value) => JSON.parse(JSON.stringify(value))

/** What a server and a client do: each change crosses a wire, and the client never sees the text. */
function follow(document, view, change) {
  const next = applyAnswerChange(view, wire(change))
  assert.deepEqual(wire(next), wire(document.snapshot()))
  return next
}

test("the package has the 7 names of 0.1.0 and 13 new ones, and the three schemas", () => {
  assert.deepEqual(Object.keys(api).sort(), [
    "ANSWER_BLOCK_SCHEMA_VERSION", "ANSWER_CHANGE_VERSION", "AnswerDocumentError", "answerBlockIsObject", "answerListDepths",
    "answerSnapshotBlocks", "applyAnswerBlockPatches", "applyAnswerChange", "createAnswerDocument", "createAnswerMarkdownStream",
    "emptyAnswerSnapshot", "parseAnswerChart", "parseAnswerDocument", "parseAnswerMarkdown", "readAnswerContent", "readAnswerInline",
    "readTaskItem", "reuseAnswerBlocks", "validateAnswerBlocks", "writeAnswerMarkdown",
  ])
  assert.equal(blockSchema["x-schema-version"], 1)
  assert.match(changeSchema.$id, /answer-change\.v1/)
  assert.match(changeSchemaV2.$id, /answer-change\.v2/)
})

test("a receiver that gets only the changes has the snapshot of the sender after every call", () => {
  const texts = [
    ...["cases", "fence-cases", "document-cases"].flatMap(read).map((item) => item.markdown ?? item.text),
    ...generateParityCorpus({ each: 150 }).map((item) => item.markdown),
  ]
  assert.ok(texts.length > 700 && texts.every((text) => typeof text === "string"))
  const runs = [undefined, { changeVersion: 2 }].flatMap((options) => texts.map((text, index) => ({ options, text, index })))
  for (const { options, text, index } of runs) {
    const document = createAnswerDocument(options)
    const size = 1 + (index % 9)
    let view = emptyAnswerSnapshot
    for (let at = 0; at < text.length; at += size) view = follow(document, view, document.append(text.slice(at, at + size)))
    // A restart from the stored text has the same nodes, so a client can go on with its keys.
    const restarted = createAnswerDocument()
    restarted.append(text)
    assert.deepEqual(wire(restarted.snapshot().nodes), wire(view.nodes))

    view = follow(document, view, document.finish())
    assert.deepEqual(wire(view.nodes), wire(parseAnswerDocument(text).nodes))
    assert.deepEqual(wire(view.nodes), wire(readAnswerNodes(text, true).nodes))
    assert.equal(api.validateAnswerBlocks(api.answerSnapshotBlocks(view)).valid, true)

    const edited = text.slice(0, text.length >> 1) + "\n\nNew **words**\n\n" + text.slice(text.length >> 1)
    view = follow(document, view, document.sync(edited))
    view = follow(document, view, document.sync(edited + "\n\n- end"))
    follow(document, view, document.finish())
  }
})

test("a change of version 2 sends a whole item when its mark changed", () => {
  for (const [before, after] of [["- a\n- b", "  - a\n- b"], ["1. a\n2. b", "7. a\n2. b"], ["- a\n- b", "- a!\n  - b!"]]) {
    const document = createAnswerDocument({ changeVersion: 2 })
    const view = follow(document, emptyAnswerSnapshot, document.append(before))
    const change = document.sync(after)
    follow(document, view, change)
    assert.ok(change.ops.some((op) => op.op === "children" && op.marks), JSON.stringify(change))
  }
})

test("the content readers understand the nodes of a document that a receiver built", () => {
  const text = [
    "> [!WARNING] Costs rose, see [2] and \\(a*b*c\\)", "- [x] Plan\n  - [ ] Build\n    1. Test", "$$\nx^2\n$$", "[^2]: The **report**",
    "```diff\n- old\n+ new\n```", "```embed\nid: file-1\nkind: file\ntitle: Report\nbytes: 2048\n```", "Price $5 and $$y$$",
  ].join("\n\n")
  const document = createAnswerDocument()
  let view = emptyAnswerSnapshot
  for (const unit of text) view = follow(document, view, document.append(unit))
  view = follow(document, view, document.finish())

  const contents = view.nodes.map((node) => api.readAnswerContent(node.block))
  assert.deepEqual(contents.map((content) => content?.kind ?? null).filter(Boolean), ["callout", "math", "footnotes", "diff", "embed"])
  assert.deepEqual(
    api.readAnswerInline(contents[0].runs).filter((part) => part.kind !== "run").map((part) => part.id ?? part.source),
    ["2", "a*b*c"],
  )
  const lists = view.nodes.filter((node) => node.block.type === "list")
  assert.deepEqual(api.answerListDepths(lists.flatMap((node) => node.marks.map((mark) => mark.indent))), [0, 1, 2])
  assert.deepEqual(lists[0].block.items.map((item) => api.readTaskItem(item)?.checked), [true, false])
  const last = view.nodes.at(-1).block
  assert.deepEqual(api.readAnswerInline(last.runs).filter((part) => part.kind === "math").map((part) => part.source), ["y"])
})
