# Changelog

There are no tags and no npm releases. A version is a commit on `main`.

## Unreleased

### Fixed

- Documents in TypeScript and Swift keep balanced and escaped parentheses in links and hide pending destinations. Empty labels and unfinished destinations no longer interfere with a following link. A closing backtick restores the full code span across updates.
- A link that fills a bold or italic span keeps its style while the closing stars arrive, including when the destination contains stars. A preceding code span or formula no longer exposes a pending destination. Whole-line bold links keep their heading level and any trailing colon.
- Table cells accept escaped pipes, including in code spans. A header and separator with outer pipes can form a one-column table.
- The older block parser and TypeScript stream support these [rules](docs/SYNTAX.md#links-and-tables-in-documents) with `extendedMarkdown: true`. Their defaults and the 0.1.0 rollback behavior are unchanged.

### Added

- **Changes of version 2,** in both languages. With `changeVersion: 2`, a growing table row or list item sends its new text and not the whole row or item. For 16,384 characters in one cell, one at a time, that is 1.8 MB in place of 404 MB. `applyAnswerChange` and Swift `apply` read both versions, and the snapshots are the same. The default stays version 1, whose JSON is unchanged. [Changes of version 2](docs/API.md#changes-of-version-2) · [How to turn it on](docs/MIGRATION.md#send-changes-of-version-2)
- **JSON Schema** for them: `@phil8-li/open-answer-markdown/schema/change-v2`.
- **`writeAnswerMarkdown`** in TypeScript and Swift gives blocks or nodes as Markdown that is read as the same blocks. Both languages write the same text. [API](docs/API.md#write-and-reuse-blocks)
- **`reuseAnswerBlocks`** in TypeScript and Swift puts the old blocks, or the old nodes with their keys, in the place of equal new ones. After one edit in 500 blocks, 499 stay the same objects.
- **Rewindable local parse points** in both TypeScript (`src/answer-engine.ts`) and Swift (`Sources/AnswerMarkdown/`) for open table rows, open list items, open ATX headings, provisional whole-line bold (`**`) headings, open link destinations, and unclosed openers followed by completed inline spans. Cuts single-character open-row and unclosed-`**` parse work by >99.5% at 8 KB with 1.03x–1.20x doubling growth from 4 KB to 16 KB, while preserving all v1 block/change schemas, node keys, `acceptReference` filtering, and old snapshot immutability.
- **Open-tail adversarial suite (`test-open-tail.mjs`)** and **independent alternating AB/BA offline benchmark (`scripts/bench-open-tail.mjs`)**, plus Swift regression tests in `Tests/AnswerMarkdownTests/DocumentTests.swift`.

- **More syntax in documents,** in both languages, and in the older block parser and the TypeScript stream with `extendedMarkdown: true`. Their defaults and `legacyFences` are unchanged. [Rules](docs/SYNTAX.md#more-syntax-in-documents)
  - `***a***` is one bold and italic run, without stars that stay in the text.
  - In documents, a line that is only `$$x$$` is a formula block. It was a paragraph before.
  - Fences of tildes, `~~~`, with the same closing rule and the same data tags as fences of backticks.
  - A list mark without text is an empty item, `[{ text: "" }]`. It was a paragraph that cut the list in two. `finish` shows a last line that is only `-` as an item too.
  - Bare `https://` and `http://` addresses are links, without the punctuation after them. The scheme and the host are not checked, as for all links.

### Changed

- **Swift `Prose.tail` ownership:** detaches stored parse state before updating so growing open runs append in place without per-update array copies, and preserves open-run state across newlines.
- **The shipped JavaScript has no comments.** `npm run build` keeps them in the type declarations, so editors still show them.
- The validator, the engine, the receiver and the content readers now share one description of the block fields and the small text functions, in the internal file `src/answer-shape.ts`. Names, results, errors and their messages are the same.
- **Compressed JS code budget** in `scripts/check-consumer.mjs` and `docs/TESTING.md` raised from `44,730` to `46,000` bytes (measured `45,562` bytes) for the rewindable local parse point checkpoints; archive budget remains `60,000` bytes.

## 0.2.0

Documents: blocks with keys, a sign that a block is final, and small changes for another process, in TypeScript and Swift. Programs for 0.1.0 run without a change. [How to upgrade and go back](docs/MIGRATION.md)

### Added

- **`createAnswerDocument`, `parseAnswerDocument`** and Swift `AnswerDocument`. `append` takes new text, `sync` the full text, `finish` ends the answer. Each node has a `key`, `settled`, and facts that a block cannot hold: item numbers, indents, the info line of a fence, and the count of entries that were not valid. [API](docs/API.md#documents)
- **Changes.** `applyAnswerChange`, `emptyAnswerSnapshot`, `answerSnapshotBlocks`, and the same in Swift. A receiver needs no parser. Lost and broken changes give an `AnswerDocumentError` with a code. [Changes](docs/API.md#changes)
- **Text waits while its meaning is open,** so blocks do not vanish and come back. This includes rows of a table without outer pipes. [Held text](docs/SYNTAX.md#what-a-document-adds)
- **Formulas** `\(a\)`, `\[a\]` and `$$a$$` stay whole in documents.
- **Content readers:** `readAnswerContent`, `readAnswerInline`, `readTaskItem` and `answerListDepths` for citations, footnotes, formulas, callouts, tasks, diffs and embeds. [Syntax](docs/SYNTAX.md#content-that-readers-find)
- **JSON Schema** for snapshots and changes: `@phil8-li/open-answer-markdown/schema/change-v1`.
- The option `legacyFences` in both languages, to keep the fence rule of 0.1.0.
- The commands `test:smoke`, `test:regression`, `test:integration`, `test:compatibility`, `test:performance`, `test:stress` and `test:soak`, `scripts/bench-document.mjs`, and two generated corpora that compare TypeScript and Swift.
- Pages for [examples](docs/EXAMPLES.md), the [API](docs/API.md), [syntax](docs/SYNTAX.md), [limits](docs/LIMITS.md), [troubleshooting](docs/TROUBLESHOOTING.md), [migration](docs/MIGRATION.md), [compatibility](docs/COMPATIBILITY.md) and [performance](docs/PERFORMANCE.md). A test runs the samples.

### Changed

- **A code fence closes only on a line of backticks at least as long as its opening line,** and an opening line with one more backtick is text. Update all clients together. [The fence rule](docs/MIGRATION.md#the-fence-rule)
- **The stream reads only new text in many more cases:** with `acceptReference` or `customFences`, with citations, lone stars and pipes, in lists after a line of text, and for `diff`, `push` and `stream(text)` when the text only grew. [Numbers](docs/PERFORMANCE.md)
- After an edit, blocks that did not change keep their object.
- One update asks `acceptReference` and a fence parser at most once for each ID and each fence.
- Swift parses a whole answer without Foundation and with its own strict JSON reader.
- The bundle of the 0.1.0 functions is about twice as large, 17.6 kB with gzip.
- CI runs on Node.js 22, 24 and 26. The Swift job compares 12,000 answers and 10,000 documents with TypeScript.

### Fixed

- A nested fence lost its language and its frame, and `` ```text``` more `` lost words. The new fence rule keeps them.
- A star after an emoji opened italics on some versions of V8, for example in Node 26.
- Swift gave other blocks than TypeScript for some JSON, control characters and combining marks.
- One megabyte in pieces of one character kept up to 65 MB of heap. Now it keeps 2 to 28 MB.

## 0.1.0

The first version: a parser for TypeScript and Swift with typed blocks and schema v1, a stream with patches, frozen snapshots and source ranges in TypeScript, chart checks, and shared test cases.
