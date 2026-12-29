# Examples

Each JavaScript sample is a whole program, and `test-docs.mjs` runs it with every `npm test`. Samples with a note need a browser, React or Swift. For the shortest start, see the [README](../README.md#quick-start). [`example-document.mjs`](../example-document.mjs) in the repository shows the size of each message.

- [A server that parses, and clients that only draw](#a-server-that-parses-and-clients-that-only-draw)
- [A long row in small changes](#a-long-row-in-small-changes)
- [Draw in the DOM](#draw-in-the-dom) · [React](#react) · [SwiftUI](#swiftui)
- [References and your own fences](#references-and-your-own-fences)
- [Citations, formulas, tasks and callouts](#citations-formulas-tasks-and-callouts)
- [An edited answer](#an-edited-answer) · [Edit one block of an answer](#edit-one-block-of-an-answer) · [Store and open an answer](#store-and-open-an-answer)

## A server that parses, and clients that only draw

The first line of each connection is a snapshot. The lines after it are changes. So a client that comes late, or loses the connection, connects again and is up to date.

```js
import { createServer } from "node:http"
import { setTimeout as delay } from "node:timers/promises"
import { applyAnswerChange, createAnswerDocument } from "@phil8-li/open-answer-markdown"

// Server
const answer = createAnswerDocument()
const clients = new Set()

function publish(change) {
  if (change.from === change.to) return // nothing changed
  const line = JSON.stringify(change) + "\n"
  for (const client of clients) {
    client.write(line)
    if (answer.snapshot().finished) client.end()
    else if (client.writableLength > 1_000_000) client.destroy() // too slow: it can connect again
  }
}

const server = createServer((request, response) => {
  response.setHeader("content-type", "application/x-ndjson")
  response.write(JSON.stringify(answer.snapshot()) + "\n")
  if (answer.snapshot().finished) return response.end()
  clients.add(response)
  response.on("close", () => clients.delete(response))
})

// Client
async function follow(url, show) {
  const response = await fetch(url)
  let view
  let rest = ""
  for await (const text of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + text).split("\n")
    rest = lines.pop()
    for (const line of lines) {
      const message = JSON.parse(line)
      view = "nodes" in message ? message : applyAnswerChange(view, message)
      show(view)
    }
  }
  if (!view?.finished) throw new Error("The connection closed before the end. Call follow again.")
  return view
}

await new Promise((ready) => server.listen(0, "127.0.0.1", ready))
const url = `http://127.0.0.1:${server.address().port}`
publish(answer.append("# Rain\n\n| Day | mm |\n| --- | --- |\n"))
const following = follow(url, (view) => console.log(view.revision, view.nodes.map(({ block }) => block.type).join(" ")))
while (!clients.size) await delay(5)
publish(answer.append("| Mon | 3 |\n"))
publish(answer.append("| Tue | 5 |\n"))
publish(answer.finish())
const view = await following
console.log(view.nodes[1].block.rows.length, "rows, finished:", view.finished)
server.close()
```

```text
1 heading table
2 heading table
3 heading table
4 heading table
2 rows, finished: true
```

If `applyAnswerChange` throws, close the connection and call `follow` again. [What each error code means](LIMITS.md#error-codes)

A revision counts the updates of one document object. After a restart of the server the count starts again, so a client must take the new snapshot before it applies a change. A client that kept its old revision would take the new changes for old ones and ignore them.

## A long row in small changes

A change of version 1 has the whole table row or list item that grows. With `changeVersion: 2` (Swift: `changeVersion: .v2`), a growing open table cell or list item sends only its new text. This program sends one long cell, one character at a time, and counts what goes over the wire:

```js
import { applyAnswerChange, createAnswerDocument, emptyAnswerSnapshot } from "@phil8-li/open-answer-markdown"

function send(text, options) {
  const answer = createAnswerDocument(options)
  let view = emptyAnswerSnapshot
  let sent = 0
  const publish = (change) => {
    const message = JSON.stringify(change)
    sent += message.length
    view = applyAnswerChange(view, JSON.parse(message)) // the client reads both versions
  }
  for (const character of text) publish(answer.append(character))
  publish(answer.finish())
  return { sent, view: JSON.stringify(view) }
}

const text = "| Day | Notes |\n| --- | --- |\n| Mon | " + "Light rain. ".repeat(500) + "|"
const [one, two] = [send(text), send(text, { changeVersion: 2 })]
console.log(`${text.length} characters: ${one.sent} in version 1, ${two.sent} in version 2`)
console.log("same view:", one.view === two.view)
```

```text
6039 characters: 15597108 in version 1, 562180 in version 2
same view: true
```

If you collect text for a while only to keep a long row small on the wire, delete that code:

```diff
-let waiting = ""
-const timer = setInterval(() => {
-  if (waiting) publish(answer.append(waiting))
-  waiting = ""
-}, 100)
-const receive = (delta) => { waiting += delta }
-const end = () => { clearInterval(timer); publish(answer.append(waiting)); publish(answer.finish()) }
+const receive = (delta) => publish(answer.append(delta))
+const end = () => publish(answer.finish())
```

You can also delete code that cuts a long row or item into parts, or that compares two rows to find the new text. Keep a timer that has another reason, for example to draw at most once for each frame, or because each message of your transport is expensive.

All receivers must [read version 2 first](MIGRATION.md#send-changes-of-version-2).

## Draw in the DOM

This sample needs a browser. Each block keeps its element while it grows, and with it the scroll position. Text that did not change keeps its selection. An element is replaced only when a block needs another tag, for example a paragraph that becomes a table.

<!-- not run: needs a browser -->
```js
/** The function that you get back takes each new snapshot. `draw(node, element)` updates `element`, or returns a new one. */
export function createAnswerView(container, draw = drawBlock) {
  let shown = new Map()
  return ({ nodes }) => {
    const keys = new Set(nodes.map((node) => node.key))
    for (const [key, { element }] of shown) if (!keys.has(key)) element.remove()
    const next = new Map()
    nodes.forEach((node, position) => {
      const old = shown.get(node.key)
      let element = old?.element
      if (old?.block !== node.block) {
        element = draw(node, old?.element)
        if (old && old.element !== element) old.element.replaceWith(element)
      }
      const place = container.children[position]
      if (place !== element) container.insertBefore(element, place ?? null)
      next.set(node.key, { block: node.block, element })
    })
    shown = next
  }
}

function drawBlock({ block }, old) {
  const tag = { heading: `h${block.level + 1}`, p: "p", quote: "blockquote", table: "table", list: block.ordered ? "ol" : "ul", divider: "hr" }[block.type] ?? "pre"
  const element = old?.localName === tag ? old : document.createElement(tag)
  if (block.runs) drawRuns(element, block.runs)
  else if (block.type === "list") match(element, block.items, "li", drawRuns)
  else if (block.type === "table") match(element, [[block.header], block.rows], "tbody", (body, rows) => match(body, rows, "tr", drawRow))
  else if (tag === "pre") setText(element, block.text ?? JSON.stringify(block, null, 2)) // your views for the other types
  return element
}

const drawRow = (row, cells) => match(row, cells, "td", drawRuns)
const drawRuns = (element, runs) => match(element, runs, "span", (span, run) => {
  span.className = ["bold", "italic", "code"].filter((style) => run[style]).join(" ")
  setText(span, run.text) // for a link, check the scheme of `run.href` first
})

const drawn = new WeakMap() // the value that an element shows
function match(parent, values, tag, draw) {
  values.forEach((value, i) => {
    const element = parent.children[i] ?? parent.appendChild(document.createElement(tag))
    if (drawn.get(element) === value) return // the same object: a row or an item that did not change
    draw(element, value)
    drawn.set(element, value)
  })
  while (parent.children.length > values.length) parent.lastElementChild.remove()
}

function setText(element, text) {
  const node = element.firstChild ?? element.appendChild(document.createTextNode(""))
  if (text.startsWith(node.data)) node.appendData(text.slice(node.data.length)) // keeps a selection
  else node.data = text
}
```

If your `draw` returns a new element each time, the open block loses its scroll position, selection and focus with every piece of text. An open block can still lose the selection at its end: a mark such as `**` splits the last text.

## React

This sample was tested with React 19. The store holds the view of one answer. `memo` skips each block and each row that did not change.

```tsx
import { memo, useSyncExternalStore } from "react"
import {
  applyAnswerChange, emptyAnswerSnapshot,
  type AnswerChange, type AnswerChangeV2, type AnswerNode, type AnswerRun, type AnswerSnapshot,
} from "@phil8-li/open-answer-markdown"

export function createAnswerStore() {
  let view: AnswerSnapshot = emptyAnswerSnapshot
  const listeners = new Set<() => void>()
  const set = (next: AnswerSnapshot) => {
    view = next
    for (const listener of listeners) listener()
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    get: () => view,
    reset: set, // a snapshot from the server
    apply: (change: AnswerChange | AnswerChangeV2) => set(applyAnswerChange(view, change)),
  }
}

const Runs = memo(({ runs }: { runs: readonly Readonly<AnswerRun>[] }) => runs.map((run, i) => {
  if (run.code) return <code key={i}>{run.text}</code>
  if (run.bold) return <strong key={i}>{run.text}</strong>
  if (run.italic) return <em key={i}>{run.text}</em>
  if (run.href && /^https?:/i.test(run.href)) return <a key={i} href={run.href}>{run.text}</a>
  return run.text
}))

const Row = memo(({ cells }: { cells: readonly (readonly Readonly<AnswerRun>[])[] }) => (
  <tr>{cells.map((runs, i) => <td key={i}><Runs runs={runs} /></td>)}</tr>
))

const Block = memo(({ block }: { block: AnswerNode["block"] }) => {
  switch (block.type) {
    case "heading": return <h2><Runs runs={block.runs} /></h2>
    case "p": return <p><Runs runs={block.runs} /></p>
    case "code": return <pre><code>{block.text}</code></pre>
    case "table": return (
      <table>
        <thead><tr>{block.header.map((runs, i) => <th key={i}><Runs runs={runs} /></th>)}</tr></thead>
        <tbody>{block.rows.map((row, i) => <Row key={i} cells={row} />)}</tbody>
      </table>
    )
    default: return <pre>{JSON.stringify(block, null, 2)}</pre> // your views for the other types
  }
})

export function Answer({ store }: { store: ReturnType<typeof createAnswerStore> }) {
  const view = useSyncExternalStore(store.subscribe, store.get, store.get)
  return view.nodes.map((node) => <Block key={node.key} block={node.block} />)
}
```

## SwiftUI

`AnswerNode` is `Identifiable`, so `ForEach` keeps the view of a block while the block grows. The document can live in the app, or the app can apply changes from a server.

```swift
import AnswerMarkdown
import Foundation
import SwiftUI

@MainActor final class AnswerModel: ObservableObject {
  @Published private(set) var view = AnswerSnapshot()

  /// One line from the server: first a snapshot, then changes.
  func receive(_ line: Data, isSnapshot: Bool) throws {
    if isSnapshot { view = try AnswerSnapshot(json: line) } else { try view.apply(AnswerChange(json: line)) }
  }
}

struct AnswerView: View {
  @ObservedObject var model: AnswerModel

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 8) {
      ForEach(model.view.nodes) { node in
        switch node.block {
        case .heading(_, let runs): Text(runs.map(\.text).joined()).font(.headline)
        case .paragraph(let runs): Text(runs.map(\.text).joined())
        case .code(let text, _): Text(text).font(.system(.body, design: .monospaced))
        default: Text(String(describing: node.block)) // your views for the other types
        }
      }
    }
  }
}
```

## References and your own fences

`acceptReference` decides which IDs of a `context` fence may appear. A rejected ID is in no node and in no change; only the count `withheld` says that there was one. `customFences` turns a closed fence with your tag into a block.

```js
import { createAnswerDocument } from "@phil8-li/open-answer-markdown"

const allowed = new Set(["doc-7"]) // the documents that this person may open
const answer = createAnswerDocument({
  acceptReference: (id) => allowed.has(id),
  customFences: { thought: (body) => ({ type: "quote", runs: [{ text: body }] }) },
})
answer.append("```context\ndoc-7\ndoc-8\n```\n\n```thought\nCheck the total first.\n```\n")
answer.finish()

const view = answer.snapshot()
console.log(JSON.stringify(view.nodes.map((node) => node.block)))
console.log("withheld:", view.withheld)
```

```text
[{"type":"context","refs":["doc-7"]},{"type":"quote","runs":[{"text":"Check the total first."}]}]
withheld: 1
```

Both functions run in the middle of an update. Keep them fast and synchronous, and load the catalog before you start. [The exact rules](API.md#callbacks)

## Citations, formulas, tasks and callouts

The blocks stay plain. A reader finds the special content, and returns `null` when there is none. If you do not call a reader, the person sees the text as it was written.

```js
import {
  answerListDepths, parseAnswerDocument, readAnswerContent, readAnswerInline, readTaskItem,
} from "@phil8-li/open-answer-markdown"

const { nodes } = parseAnswerDocument([
  "> [!WARNING] Costs rose [1]",
  "The area is \\(a*b\\).",
  "- [x] Plan\n  - [ ] Build",
  "```embed\nid: file-1\nkind: file\ntitle: Report\nbytes: 2048\n```",
].join("\n\n"))

const callout = readAnswerContent(nodes[0].block)
console.log(callout.kind, callout.tone, readAnswerInline(callout.runs).map((part) => part.kind))

const known = new Set(["1"]) // the sources that you have
console.log(readAnswerInline(nodes[1].block.runs, (id) => known.has(id))[1])

const depths = answerListDepths(nodes[2].marks.map((mark) => mark.indent))
nodes[2].block.items.forEach((item, i) => console.log("  ".repeat(depths[i]), readTaskItem(item)))

console.log(readAnswerContent(nodes[3].block).embed)
```

```text
callout warning [ 'run', 'citation' ]
{
  kind: 'math',
  source: 'a*b',
  display: false,
  run: { text: '\\(a*b\\)' }
}
 { checked: true, runs: [ { text: 'Plan' } ] }
   { checked: false, runs: [ { text: 'Build' } ] }
{ id: 'file-1', kind: 'file', title: 'Report', bytes: 2048 }
```

[The syntax that each reader accepts](SYNTAX.md#content-that-readers-find)

## An edited answer

`sync` takes the full text. If the text only grew, it is an append. If not, the nodes before and after the edit keep their key and their object, so a view draws only what changed.

```js
import { createAnswerDocument } from "@phil8-li/open-answer-markdown"

const answer = createAnswerDocument()
answer.append("# Plan\n\nFirst, measure.\n\n- Build\n- Test\n")
const before = answer.snapshot().nodes

const change = answer.sync("# Plan\n\nFirst, ask.\n\n- Build\n- Test\n")
const after = answer.snapshot().nodes
console.log(change.ops.map(({ op, at, remove }) => ({ op, at, remove })))
console.log(after.map((node, i) => `${node.key} ${node.block === before[i].block ? "same" : "new"}`).join(", "))
```

```text
[ { op: 'splice', at: 1, remove: 1 } ]
0 same, 8 new, 25 same
```

After `finish`, `sync` opens the document again. Call `finish` once more when the new text is complete.

## Edit one block of an answer

A person edits one block, and the store keeps Markdown text. `writeAnswerMarkdown` serializes blocks or nodes back to Markdown (lengthening fences around inner backticks and escaping pipes in table cells). After the next load, `reuseAnswerBlocks` puts the old objects back for every unchanged block, so `===` or `React.memo` skips them.

```js
import { answerSnapshotBlocks, parseAnswerDocument, reuseAnswerBlocks, writeAnswerMarkdown } from "@phil8-li/open-answer-markdown"

const shown = parseAnswerDocument("# Trip\n\nTake a coat.\n\n| Day | Rain |\n| --- | --- |\n| Mon | 4 mm |")

// Edit: change one block, and write all blocks as Markdown for the store.
const nodes = [...shown.nodes]
nodes[1] = { ...nodes[1], block: { type: "p", runs: [{ text: "Take " }, { text: "boots", bold: true }, { text: "." }] } }
const text = writeAnswerMarkdown(nodes)
console.log(text)

// Load: the parser makes new objects. The old ones come back where nothing changed.
const parsed = parseAnswerDocument(text)
const next = reuseAnswerBlocks(shown, parsed)
console.log(next.nodes.map((node, i) => `${node.key} ${node === shown.nodes[i] ? "same" : "new"}`).join(", "))

// Plain blocks work the same way (strict === identity for unchanged blocks).
const oldBlocks = answerSnapshotBlocks(shown)
const reused = reuseAnswerBlocks(oldBlocks, answerSnapshotBlocks(parsed))
console.log("reused blocks:", reused.filter((block, i) => block === oldBlocks[i]).length, "of", reused.length)
```

```text
# Trip

Take **boots**.

| Day | Rain |
| --- | --- |
| Mon | 4 mm |
0 same, 8 new, 22 same
reused blocks: 2 of 3
```

What custom code each function lets you delete (both have the same names in Swift):

- **`writeAnswerMarkdown`:** delete your hand-rolled block-to-Markdown serializer, backtick fence-length calculation, table pipe escaping, and list-marker formatting.
- **`reuseAnswerBlocks`:** delete your custom block-diff or reconciler, per-block `JSON.stringify` equality checks, content-keyed render caches, and old-to-new node key maps.

## Store and open an answer

Store the text. It is the truth, and every version can read it. A snapshot is a cache of it.

```js
import { answerSnapshotBlocks, createAnswerDocument, parseAnswerDocument, validateAnswerBlocks } from "@phil8-li/open-answer-markdown"

const text = "# Forecast\n\n- Rain\n- Wind"

// An answer that is complete: all nodes are settled.
const stored = parseAnswerDocument(text)
console.log(stored.finished, stored.nodes.map((node) => node.key))

// An answer that goes on, for example after a restart. Without edits, the keys are the same as before the restart.
const answer = createAnswerDocument()
answer.append(text)
answer.append("\n- Snow")
console.log(answer.snapshot().nodes[1].block.items.length, answer.snapshot().nodes.map((node) => node.key))

// Blocks for code that was written for 0.1.0. Check data that you did not make yourself.
const blocks = answerSnapshotBlocks(stored)
console.log(validateAnswerBlocks(blocks))
```

```text
true [ '0', '12' ]
3 [ '0', '12' ]
{ valid: true, schemaVersion: 1, errors: [] }
```
