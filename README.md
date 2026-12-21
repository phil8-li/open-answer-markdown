# Open Answer Markdown

Parse streaming Markdown into typed blocks in TypeScript and Swift. Includes tables, charts, and 117 shared test cases.

[![Tests](https://github.com/phil8-li/open-answer-markdown/actions/workflows/test.yml/badge.svg)](https://github.com/phil8-li/open-answer-markdown/actions/workflows/test.yml) · [MIT License](LICENSE)

## Quickstart

Use Node.js 22 or newer and npm.

```sh
git clone https://github.com/phil8-li/open-answer-markdown.git
cd open-answer-markdown
npm ci
npm test
node example.mjs
```

## Try TypeScript

The parser handles inline marks, lists, quotes, code fences and structured data. It supports a subset of Markdown. To use the built package in another project, run `npm install /path/to/open-answer-markdown` there.

```ts
import { createAnswerMarkdownStream } from '@phil8-li/open-answer-markdown'
const parse = createAnswerMarkdownStream({ streaming: true })
parse('A **part')
parse('A **partial** result')
```

Pass the full accumulated string each time. For final text call parseAnswerMarkdown without streaming. Treat links and opaque references as untrusted data. Resolve them against your own permissions and validate URL schemes before rendering. Tool and option blocks are inert descriptions.

## Try Swift

Run `swift test` with Swift 6. Add the local package and link the AnswerMarkdown product.

```swift
import AnswerMarkdown
let blocks = parseAnswerMarkdown("# Forecast\n\n- Rain")
```

The shared cases live in [cases.json](Tests/AnswerMarkdownTests/cases.json). Add a case with expected blocks before changing either parser.

## License

Released under the [MIT License](LICENSE).

## Maintainer handoff

The TypeScript parser now accepts an optional reference predicate for context fences. Supply the same predicate for incremental and settled parsing. The Swift parser currently uses the default policy.

Read the [handoff](docs/HANDOFF.md), [requirements](docs/REQUIREMENTS.md) and [test guide](docs/TESTING.md).

### Swift integration

Swift callers can use parseAnswerMarkdown(_:options:acceptReference:) to enforce local reference rules. Keep the default parser and answerBlocksJSON fixture output stable.
