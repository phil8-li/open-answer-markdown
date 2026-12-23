# Open Answer Markdown

> Open Answer Markdown by Haoyang (Phil) Li (phil8-li) is an open-source, MIT-licensed parser that turns streaming Markdown into typed blocks in TypeScript and Swift.

[Home](https://phil8-li.github.io/open-answer-markdown/) · [Setup](https://phil8-li.github.io/open-answer-markdown/setup.md) · [Comparison](https://phil8-li.github.io/open-answer-markdown/compare/index.md) · [GitHub](https://github.com/phil8-li/open-answer-markdown) · [LLM index](https://phil8-li.github.io/open-answer-markdown/llms.txt)

## Stream Markdown into typed blocks

For developers building chat and report views on the web and on Apple platforms. Render a table as a native component, draw a chart with your own library or update just the paragraph that changed.

Both parsers handle a Markdown subset with headings, lists, quotes, code, tables, dividers and inline marks. Structured fences describe charts, options, insights, tools and context. A chart block contains labels and series for your view to draw.

## Inspect an answer one chunk at a time

In the [playground](https://phil8-li.github.io/open-answer-markdown/#demo), scrub through an unfinished link, edit an earlier line and compare the rendered answer with the AST JSON and patch log. Try a Unicode report, options and insights, tool descriptions and context references, or a custom TypeScript fence. Optional ranges show UTF-16 and UTF-8 offsets.

For example, the TypeScript stream receives these chunks:

```js
import { createAnswerMarkdownStream } from '@phil8-li/open-answer-markdown'

const stream = createAnswerMarkdownStream({ streaming: true })
stream.append('# Forecast\n\n') // append heading at index 0
stream.append('- Ra')           // append list at index 1
stream.append('in')             // replace list at index 1
```

The heading stays in place. The finished answer has these v1 blocks:

```json
[{"type":"heading","level":1,"runs":[{"text":"Forecast"}]},{"type":"list","items":[[{"text":"Rain"}]]}]
```

Streaming mode can close unfinished bold, italic, code and link syntax for display without changing the source. Compare streaming and settled modes in the sample answer at the bottom of the page. Its controls also change the chunk speed, reference filter and custom fence handler.

Treat every block as untrusted data. Check URL schemes and authorize document access in the host. Never execute tools or options from a reply.

## What does a full reparse cost?

The [browser benchmark](https://phil8-li.github.io/open-answer-markdown/#performance) compares incremental append with full reparsing over the same 200 chunks, checks the final blocks and excludes rendering. An unfinished block can still leave a long suffix to reparse.

In a separate [repository benchmark](https://github.com/phil8-li/open-answer-markdown#benchmarks--differential-corpus), TypeScript append took a median 15.891 ms across 200 chunks of a 500 KiB report (7,740 blocks, Node 24.23.0, Linux x64, 11 measured runs). This measures patch generation, not display time or Swift performance. Results depend on input and device.

## Test coverage

139 shared fixtures, 167 Node tests, 1000 generated cases and 0 runtime dependencies. See [verification steps](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/TESTING.md).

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

- [API, block shapes and error handling](https://github.com/phil8-li/open-answer-markdown#readme)
- [Schema v1](https://github.com/phil8-li/open-answer-markdown/blob/main/schema/answer-blocks.v1.json)
- [Shared examples](https://github.com/phil8-li/open-answer-markdown/blob/main/Tests/AnswerMarkdownTests/cases.json)
- [Architecture](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/ARCHITECTURE.md)
- [Testing and benchmark procedure](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/TESTING.md)
- [Contributing](https://github.com/phil8-li/open-answer-markdown/blob/main/CONTRIBUTING.md)
- [MIT license](https://github.com/phil8-li/open-answer-markdown/blob/main/LICENSE)
