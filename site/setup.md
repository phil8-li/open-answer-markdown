# Open Answer Markdown setup for developers and coding agents

> Open Answer Markdown by Haoyang (Phil) Li (phil8-li) is an open-source, MIT-licensed parser that turns streaming Markdown into typed blocks in TypeScript and Swift.

[Home](https://phil8-li.github.io/open-answer-markdown/) · [Overview](https://phil8-li.github.io/open-answer-markdown/index.md) · [Comparison](https://phil8-li.github.io/open-answer-markdown/compare/index.md) · [Source](https://github.com/phil8-li/open-answer-markdown)

## 1. Choose a toolchain and clone

Use Git. For TypeScript, check `node --version` (22 or later; CI uses 24) and `npm --version`. For Swift, check `swift --version` (Swift 6). A Swift-only checkout does not require npm. If already in the repository, skip cloning and work from its root.

```sh
git clone https://github.com/phil8-li/open-answer-markdown.git
cd open-answer-markdown
```

## 2. Build and verify the implementation you need

### TypeScript

```sh
npm ci
npm run typecheck && npm test
node example.mjs
npm pack --dry-run
```

The tests build the package first. Expect 462 Node tests, including the 139 shared fixtures and a 1000-case generated corpus. The example prints a Forecast heading and a Rain list. Check that the archive contains dist and schema. Keep site assets out of the package.

For a local install, run `npm install ../open-answer-markdown` from a sibling npm project **after** building. For a distribution test, follow the [clean archive install](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/TESTING.md#distribution-check). The ESM entry point is `@phil8-li/open-answer-markdown` and the JSON Schema export is `@phil8-li/open-answer-markdown/schema/v1`.

### Swift

```sh
swift test
```

Expect the native tests to finish without failures, including the fixture loop. Add this checkout as a local Swift package and link the AnswerMarkdown product (iOS 16+ or macOS 13+ on Apple platforms).

```swift
import AnswerMarkdown
let partial = parseAnswerMarkdown("# Forecast\n\n- Ra", options: .init(streaming: true))
let finalBlocks = parseAnswerMarkdown("# Forecast\n\n- Rain")
```

## 3. Connect a stream

Decode the transport into text first. In Swift pass all text received so far. In TypeScript keep one stream per answer and apply each update in order:

```js
import { createAnswerMarkdownStream, applyAnswerBlockPatches, parseAnswerMarkdown, validateAnswerBlocks } from '@phil8-li/open-answer-markdown'

const stream = createAnswerMarkdownStream({ streaming: true })
const visible = []
let text = ''
for (const delta of ['# Forecast\n\n', '- Ra', 'in']) {
  text += delta
  applyAnswerBlockPatches(visible, stream.append(delta).patches)
}
const finalBlocks = parseAnswerMarkdown(text)
const check = validateAnswerBlocks(finalBlocks)
if (!check.valid) throw new Error(JSON.stringify(check.errors))
```

Use `stream.diff(fullText)` for a correction. Reserve append for new text. Rebuild from the full snapshot after a missed update. Finish with a settled parse; if you use a custom reference policy, supply the same predicate in both modes.

Treat every block as untrusted data. Check URL schemes and authorize document access in the host. Never execute tools or options from a reply.

## 4. Handle failures

- Build fails: confirm the checkout root, Node version and lockfile, then run `npm ci` and `npm run build`. Do not edit generated JavaScript to fix TypeScript errors.
- Missing Swift toolchain: report native tests as skipped. Run them on a Swift 6 host.
- Invalid chart: keep the source. Malformed data can produce a code block; try again once the full chart arrives. Reject invalid stored blocks using the validator’s error paths.
- Test mismatch: record the failing command, versions, smallest synthetic input and expected blocks in an [issue](https://github.com/phil8-li/open-answer-markdown/issues). Keep private replies out of fixtures.

## Project references

- [API, block shapes and error handling](https://github.com/phil8-li/open-answer-markdown#readme)
- [Schema v1](https://github.com/phil8-li/open-answer-markdown/blob/main/schema/answer-blocks.v1.json)
- [Shared examples](https://github.com/phil8-li/open-answer-markdown/blob/main/Tests/AnswerMarkdownTests/cases.json)
- [Architecture](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/ARCHITECTURE.md)
- [Testing and benchmark procedure](https://github.com/phil8-li/open-answer-markdown/blob/main/docs/TESTING.md)
- [Contributing](https://github.com/phil8-li/open-answer-markdown/blob/main/CONTRIBUTING.md)
- [MIT license](https://github.com/phil8-li/open-answer-markdown/blob/main/LICENSE)
