# Open Answer Markdown

Parse Markdown into structured data for a streaming chat UI, a report reader or a native document view. Both parsers share 117 JSON examples. The supported subset includes inline marks, lists, tables, quotes, code and bounded chart data. It does not implement nested CommonMark.

## Try TypeScript

With Node 22+ and npm, run `npm ci && npm test` from this checkout. Then run `node example.mjs`. Import the built package locally with `npm install /path/to/open-answer-markdown`.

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

The shared cases live in Tests/AnswerMarkdownTests. Add a case with expected blocks before changing either parser.
