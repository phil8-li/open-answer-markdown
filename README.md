# Open Answer Markdown

Open Answer Markdown (`v0.2.0`, active 0.x release) by [Phil Li (Haoyang Li)](https://www.haoyangli.com) ([`@phil8-li`](https://github.com/phil8-li)) reads an answer while it arrives and turns it into typed blocks for your own views, in TypeScript and Swift. An update does not read finished text again, also in a long table or a long code block. MIT licensed, with no runtime dependencies.

[Live demo](https://phil8-li.github.io/open-answer-markdown/) · [Setup guide](https://phil8-li.github.io/open-answer-markdown/setup.md) · [Compare approaches](https://phil8-li.github.io/open-answer-markdown/compare/) · [Markdown overview](https://phil8-li.github.io/open-answer-markdown/index.md) · [LLM index](https://phil8-li.github.io/open-answer-markdown/llms.txt)

[![Tests](https://github.com/phil8-li/open-answer-markdown/actions/workflows/test.yml/badge.svg)](https://github.com/phil8-li/open-answer-markdown/actions/workflows/test.yml) · [MIT License](LICENSE)

## Who is it for?

Use it for chat and report views, when a web app and a Swift app must show the same answer, or when a server parses and the clients only draw.

| It does | It does not do |
| --- | --- |
| Reads headings, lists, tables, quotes, code, formulas and inline marks | Cover all of CommonMark. [What it reads](docs/SYNTAX.md) |
| Reads fences for charts, options, insights, tools and references as data | Draw anything, or produce HTML |
| Gives each block a key, and says when it is final | Send, store or merge answers |
| Sends a change to another process that has no parser | Check links, authorize documents or run tools. Your app does. |

If you need ready-made HTML or a full CommonMark tree, choose a renderer or a parser for that dialect.

## Install

The package is not on the npm registry. Install one commit from GitHub. You need Node.js 22 or newer, or a browser with ES modules.

```sh
npm install https://codeload.github.com/phil8-li/open-answer-markdown/tar.gz/1a5c706ad5004acb8ba2e9e62cab81423d116f65
```

For Swift 6, iOS 16 or macOS 13, add the package and the product `AnswerMarkdown`:

```swift
.package(url: "https://github.com/phil8-li/open-answer-markdown.git", revision: "1a5c706ad5004acb8ba2e9e62cab81423d116f65")
```

## Quick start

Save this as `quickstart.mjs` and run `node quickstart.mjs`. Pass **only the new characters** (the incremental delta) to `answer.append(delta)` — unlike `answer.sync(fullText)` or the older 0.1.0 callable `stream(fullText)`, which take the **full answer text so far**. One side parses; the other gets small JSON messages and never sees the text.

```js
import { applyAnswerChange, createAnswerDocument, emptyAnswerSnapshot } from "@phil8-li/open-answer-markdown"

const answer = createAnswerDocument() // where the text arrives, for example a server
let view = emptyAnswerSnapshot // where the answer is shown, for example a browser

function send(change) {
  const message = JSON.stringify(change)
  view = applyAnswerChange(view, JSON.parse(message))
  const blocks = view.nodes.map(({ key, settled, block }) => `${key} ${block.type}${settled ? "" : "…"}`)
  console.log(`revision ${view.revision}: ${blocks.join(", ")}`)
}

// append(delta) takes ONLY new characters, not the full text (unlike 0.1.0 stream(fullText)).
for (const delta of ["# Fore", "cast\n\n- Ra", "in\n- Wind", "\n\n| Day | Rain |\n", "| --- | --- |\n| Mon | 3 mm |"]) {
  send(answer.append(delta))
}
send(answer.finish()) // always call this at the end
```

```text
revision 1: 0 heading…
revision 2: 0 heading, 12 list…
revision 3: 0 heading, 12 list…
revision 4: 0 heading, 12 list
revision 5: 0 heading, 12 list, 27 table…
revision 6: 0 heading, 12 list, 27 table
```

If you parse and draw in the same place, use `answer.snapshot().nodes` and ignore the changes. The same in Swift:

```swift
import AnswerMarkdown

var answer = AnswerDocument()
for delta in ["# Fore", "cast\n\n- Ra", "in"] {
  _ = try answer.append(delta)
}
_ = answer.finish()
for node in answer.snapshot.nodes { print(node.key, node.settled, node.block) }
```

Next: [examples](docs/EXAMPLES.md) for a server, version 2 changes, editing blocks, the DOM, React, SwiftUI, citations and tasks.

## The ideas

- **Document.** `createAnswerDocument()` holds one answer. `append(delta)` takes only new text, `sync(fullText)` takes the full text after an edit, and `finish()` reads the end as final.
- **Node.** One block with a `key`. The key stays the same while the block grows, so use it as the list key of your view.
- **Settled.** `settled: true` means that no later `append` changes this node. Other nodes can still change, also their type.
- **Held text.** Text waits while its meaning is open, such as a table header without its separator line. So blocks do not appear, vanish and come back. `finish` shows everything.
- **Change.** What one call changed, from revision `from` to `to`. A repeated change does nothing. A missing one throws `gap`: ask for a snapshot.
- **Block.** Plain data with a `type`. [`readAnswerContent` and `readAnswerInline`](docs/API.md#content-readers) find callouts, citations, formulas, diffs and attachments in it. [`writeAnswerMarkdown` and `reuseAnswerBlocks`](docs/API.md#write-and-reuse-blocks) serialize edited blocks and keep unchanged block objects.

There is also a [stream that returns only blocks](docs/API.md#blocks-without-a-document), the API of version 0.1.0 (its callable `stream(fullText)` takes full text; `stream.append(delta)` takes new text). It still works.

## Limits

- **Every block is untrusted data.** Allow only the URL schemes that you want, check who may open a reference, and never execute `tools` or `options`. [Your duties](docs/LIMITS.md#what-your-app-must-do)
- One answer has at most 16,777,216 UTF-16 units, unless you set another limit.
- Open lines, bare addresses and common unclosed marks parse linearly; a few marks do not when they repeat thousands of times. A change has the whole open table row or list item, unless you set [`changeVersion: 2`](docs/API.md#changes-of-version-2). [What still grows](docs/LIMITS.md#costs-that-still-grow)
- Version 0.2.0 closes code fences by another rule than 0.1.0. Update all clients together, or [keep the old rule](docs/MIGRATION.md#the-fence-rule).
- Nobody has measured it on a phone. [What was tested](docs/COMPATIBILITY.md) · [Numbers](docs/PERFORMANCE.md)

## Work on the source

```sh
git clone https://github.com/phil8-li/open-answer-markdown.git
cd open-answer-markdown
npm ci
npm run typecheck && npm test
```

For Swift, run `swift test`. [Contributing](CONTRIBUTING.md)

## Documentation

| Page | Read it for |
| --- | --- |
| [Examples](docs/EXAMPLES.md) | Programs that you can copy |
| [Streaming response](examples/streaming-response/README.md) | Reference app with resumable stream, keyed DOM and Swift parity |
| [Phone benchmark](examples/phone-benchmark/README.md) | Ready-to-run Swift 6 / SwiftUI iOS benchmark harness (no real-phone numbers yet) |
| [API](docs/API.md) | Every public name in both languages |
| [Syntax](docs/SYNTAX.md) | The Markdown that it reads, and the fences for data |
| [Limits](docs/LIMITS.md) | Error codes, sizes, costs and the duties of your app |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | Symptom, cause and fix |
| [Migration](docs/MIGRATION.md) | Upgrade from 0.1.0, go back, and store answers |
| [Compatibility](docs/COMPATIBILITY.md) | Runtimes, versions and languages, tested and not tested |
| [Performance](docs/PERFORMANCE.md) | Numbers, and how to measure |
| [Architecture](docs/ARCHITECTURE.md) | How it works, and what must stay true |
| [Changelog](CHANGELOG.md) | What changed |

To maintain it, read [AGENTS.md](AGENTS.md), [testing](docs/TESTING.md), the [handoff](docs/HANDOFF.md) and the [roadmap](docs/ROADMAP.md).
