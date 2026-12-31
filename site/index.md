# Open Answer Markdown

> Open Answer Markdown v0.2.0 by Phil Li (Haoyang Li, phil8-li) is an open-source, MIT-licensed parser (active 0.x release) that turns streaming Markdown into typed blocks in TypeScript and Swift.

[Home](https://phil8-li.github.io/open-answer-markdown/) · [Setup](https://phil8-li.github.io/open-answer-markdown/setup.md) · [Comparison](https://phil8-li.github.io/open-answer-markdown/compare/index.md) · [GitHub](https://github.com/phil8-li/open-answer-markdown) · [LLM index](https://phil8-li.github.io/open-answer-markdown/llms.txt)

## Show an answer while it is still arriving

For developers building chat and report views on the web and on Apple platforms. Render a table as a native component, draw a chart with your own library or update just the paragraph that changed.

Both parsers handle a Markdown subset with headings, lists, quotes, code, tables, dividers and inline marks. Structured fences describe charts, options, insights, tools and context. A chart block contains labels and series for your view to draw.

## Step through an unfinished answer

In the [demo](https://phil8-li.github.io/open-answer-markdown/#demo), one slider adds or removes a chunk of Markdown. Choose an unfinished link, a growing table, a chart or a code block. The page shows the source, the block it draws, and the key, type and final mark that the parser returns. While the data of a chart is not complete, its type is `code`. The same key then becomes a `chart` block.

For example, a document receives these pieces:

```js
import { createAnswerDocument } from '@phil8-li/open-answer-markdown'

const answer = createAnswerDocument()
answer.append('# Forecast\n\n') // a heading, already final
answer.append('- Ra')           // a list with one item
answer.append('in')             // the change says only that the item is now "Rain"
answer.finish()                 // everything is final
console.log(JSON.stringify(answer.snapshot().nodes.map(node => node.block)))
```

It prints these v1 blocks:

```text
[{"type":"heading","level":1,"runs":[{"text":"Forecast"}]},{"type":"list","items":[[{"text":"Rain"}]]}]
```

Each block has a key that stays the same while the block grows, and a flag that says when it is final. Another process can apply the changes without a parser. Swift has the same document.

The package also has the API of version 0.1.0, a stream that returns only blocks. Its streaming mode closes unfinished bold, italic, code and link syntax for display without changing the source.

Treat every block as untrusted data. Check URL schemes and authorize document access in the host. Never execute tools or options from a reply.

## Compatibility and limitations

- **Version & maturity:** `v0.2.0` (active 0.x release; block schema v1 and 0.1.0 APIs stay supported, and both languages cross-apply `v: 1` and `v: 2` changes).
- **What was tested (see docs/COMPATIBILITY.md):** Node.js 22, 24, and 26, TypeScript 5.9, esbuild, Chrome 160 / Chromium 153, and Swift 6.1 and 6.4 on macOS (111/111 local Swift 6.4 tests; 59/59 Swift 6.1 in CI at commit `e55dddd`). Safari, Firefox, Swift on Linux, and physical iPhone hardware (speed, memory, energy) are not yet tested.
- **Boundaries:** Markdown subset (not full CommonMark); does not render HTML, draw charts, store/transmit answers, authorize links/references, or execute tools.

## What does a full reparse cost?

On a development machine (Apple M5 Pro, Node 24.24, load from other work), 64 new characters for a table of 1 MB took 0.12 to 0.16 ms from the parser through JSON to the receiver. The patches of version 0.1.0 took 26 to 42 ms for the same job. The JSON has 264 characters instead of 2.6 million. These are medians of 100 updates in two rounds, without drawing. [All numbers, what costs more, and the commands](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/PERFORMANCE.md)

## Test coverage

v0.2.0 · 139 shared fixtures, 669 Node tests, 1000 generated cases and 0 runtime dependencies. See [verification steps](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/TESTING.md).

## Get started from source

For TypeScript use Git, Node.js 22 or newer and npm:

```sh
git clone https://github.com/phil8-li/open-answer-markdown.git
cd open-answer-markdown
npm ci
npm run typecheck && npm test
```

For Swift 6 run `swift test` in the checkout instead of the npm commands. See the [coding-agent setup guide](https://phil8-li.github.io/open-answer-markdown/setup.md) for integration and troubleshooting.

## Help both parsers agree

[Report a bug or propose a fixture](https://github.com/phil8-li/open-answer-markdown/issues/new) with a small synthetic example and the expected blocks. Add a regression case when sending a fix.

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
