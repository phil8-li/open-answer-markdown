# Open Answer Markdown setup for developers and coding agents

> Open Answer Markdown v0.2.0 by Phil Li (Haoyang Li, phil8-li) is an open-source, MIT-licensed parser (active 0.x release) that turns streaming Markdown into typed blocks in TypeScript and Swift.

[Home](https://phil8-li.github.io/open-answer-markdown/) · [Overview](https://phil8-li.github.io/open-answer-markdown/index.md) · [Comparison](https://phil8-li.github.io/open-answer-markdown/compare/index.md) · [Source](https://github.com/phil8-li/open-answer-markdown)

## 1. Install

For TypeScript you need Node.js 22 or newer, or a browser with ES modules. The package is not on the npm registry. Install one commit from GitHub (`v0.2.0`):

```sh
npm install https://codeload.github.com/phil8-li/open-answer-markdown/tar.gz/dd3f601510cb09aaa60d3b7e1b1a3b5575881a6a
```

For Swift 6, iOS 16 or macOS 13, add the same commit to `Package.swift`, and the product `AnswerMarkdown` to your target:

```swift
.package(url: "https://github.com/phil8-li/open-answer-markdown.git", revision: "dd3f601510cb09aaa60d3b7e1b1a3b5575881a6a")
```

## 2. Follow an answer

Decode the transport into text first. Keep one document for each answer. Give `append` only new text, and always call `finish`, also after an error or a stop: text at the end can wait until then.

```js
import { applyAnswerChange, createAnswerDocument, emptyAnswerSnapshot } from '@phil8-li/open-answer-markdown'

const answer = createAnswerDocument()
let view = emptyAnswerSnapshot
for (const delta of ['# Forecast\n\n', '- Ra', 'in']) {
  const change = answer.append(delta)
  view = applyAnswerChange(view, change) // here, or in another process that gets the change as JSON
}
view = applyAnswerChange(view, answer.finish())
for (const { key, settled, block } of view.nodes) console.log(key, settled, block.type)
```

```text
0 true heading
12 true list
```

```swift
import AnswerMarkdown

var answer = AnswerDocument()
for delta in ["# Forecast\n\n", "- Ra", "in"] { _ = try answer.append(delta) }
_ = answer.finish()
for node in answer.snapshot.nodes { print(node.key, node.settled, node.block) }
```

- Use `node.key` as the key of your view, and skip a block when `node.block` is the same object.
- Call `answer.sync(fullText)` after an edit of earlier text.
- Over a network, send a snapshot first on each connection, then changes. On any error of `applyAnswerChange`, ask for a snapshot again. [A whole server and client](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/EXAMPLES.md#a-server-that-parses-and-clients-that-only-draw)
- Store the source text. A snapshot is only a cache.

Treat every block as untrusted data. Check URL schemes and authorize document access in the host. Never execute tools or options from a reply.

## 3. Work from source

Use this to change the package or to check it. If you are already in the repository, skip the first two lines.

```sh
git clone https://github.com/phil8-li/open-answer-markdown.git
cd open-answer-markdown
npm ci
npm run typecheck && npm test
npm run test:integration
node example.mjs && node example-document.mjs
```

The tests build the package first. Expect 732 Node tests, including the 139 shared cases and 1000 generated ones. One test reports skipped unless you give it a build of version 0.1.0. For Swift, run `swift test`. If a machine cannot run it, report the Swift tests as skipped.

Read [the rules for coding agents](https://github.com/phil8-li/open-answer-markdown/blob/main/AGENTS.md) before an edit.

## 4. Handle failures

| What you see | What to do |
| --- | --- |
| The end of the answer is missing | Call `finish()` |
| `gap` or `invalid` from `applyAnswerChange` | Ask the sender for a snapshot. Nothing was applied. |
| `limit` | The text is longer than `maxChars`. Finish it, or start a new document. |
| A chart appears as code | Its JSON is not complete or not valid. Keep the text, and wait or correct it. |
| `dist` is out of date | `npm run build`. Never edit generated files. |

[All error codes](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/LIMITS.md#error-codes) · [Troubleshooting](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/TROUBLESHOOTING.md) · [Report a bug](https://github.com/phil8-li/open-answer-markdown/issues) with a short synthetic text, without private answers.

## Project references

- [Author website (Phil Li)](https://www.haoyangli.com)
- [Overview and quick start](https://github.com/phil8-li/open-answer-markdown#readme)
- [Examples](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/EXAMPLES.md)
- [API](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/API.md)
- [Syntax](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/SYNTAX.md)
- [Limits and error codes](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/LIMITS.md)
- [Troubleshooting](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/TROUBLESHOOTING.md)
- [Migration from 0.1.0](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/MIGRATION.md)
- [Compatibility](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/COMPATIBILITY.md)
- [Performance](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/PERFORMANCE.md)
- [Schema for blocks](https://github.com/phil8-li/open-answer-markdown/blob/main/schema/answer-blocks.v1.json)
- [Schema for snapshots and changes](https://github.com/phil8-li/open-answer-markdown/blob/main/schema/answer-change.v1.json)
- [Schema for changes of version 2](https://github.com/phil8-li/open-answer-markdown/blob/main/schema/answer-change.v2.json)
- [Shared examples](https://github.com/phil8-li/open-answer-markdown/blob/main/Tests/AnswerMarkdownTests/cases.json)
- [Architecture](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/ARCHITECTURE.md)
- [Testing](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/TESTING.md)
- [Rules for coding agents](https://github.com/phil8-li/open-answer-markdown/blob/main/AGENTS.md)
- [Contributing](https://github.com/phil8-li/open-answer-markdown/blob/main/CONTRIBUTING.md)
- [MIT license](https://github.com/phil8-li/open-answer-markdown/blob/main/LICENSE)
