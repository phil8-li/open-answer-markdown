# Changelog

There are no tags and no npm releases. A version is a commit on `main`.

## Unreleased

### Fixed

- **Swift, a long line that ends in `*` or backticks:** each update read the marks at the end of the line again, and copied the short form of the open text. Time grew with the square of the length, most of all in a debug build. Now each unit of the line is read once for this, and `work.read` counts it. TypeScript did not have this problem.
- **Linear worst-case scaling for lines of marks, digits, and marks after a link** in TypeScript and Swift: lines of `-`, `*`, `_`, backticks or tildes (after text or as closing fence lines), lines of only digits, `](` or `*` after `**[`, `)` after `*[a](b*`, `\(` at the start of a table cell, `*[` after `[!NOTE]`, repeated backtick with `[x](y`, and marks after a bold link with a star in its address now stay linear up to 64 KB. Also fixed four pre-existing edge cases found while fuzzing: an empty run after a complete span could vanish in long TypeScript text, `#` followed by a whole-bold line produced a level-1 heading in Swift, a bare address ending in `]` at an open-run boundary lost its pending destination in Swift, repeated `[]` was cubic in Swift, and cut search is now bounded to 16 tries in both languages.
- **Bare links in TypeScript and Swift** require an ASCII host and an optional decimal port. A visible continuation across inline marks leaves the address as text. Unicode paths still work. Closing quotes and sentence punctuation stay outside the link. A second scheme in the same visible run never starts a new link. Invisible formatting marks prevent bare links. The writer preserves literal opening brackets, and the stream keeps styled links across chunk boundaries. [Address boundaries](docs/SYNTAX.md#more-syntax-in-documents)
- **A long document no longer depends on how its text was cut.** After about 500 characters of one paragraph, item or cell, these could stay wrong, also after `finish()`: a line that is a bold link with a star in its label, such as `**[2*3 table](https://example.com)**`, and links or styles after a bold or italic link with a star in its address. While text arrived, the same could happen around open labels, addresses and formulas. Both languages were affected.
- **Linear worst-case incremental parsing and copying up to 64 KB** in TypeScript and Swift for the inputs previously listed in [Limits](docs/LIMITS.md#costs-that-still-grow), and for `](`, `\(` and `*[` that repeat without an end: repeated `[a`, unclosed `**`, backticks and `[` followed by unmatched marker runs or `$`, open link destinations followed by `*`, backticks, `$` or `\` (fixing cubic backslash scans), adjacent-block transitions (`intro\n- `, text after a table row before its first pipe, and bare `#\n` + text), and long runs of trailing spaces on open lines.
- Documents in TypeScript and Swift keep balanced and escaped parentheses in links and hide pending destinations. Empty labels and unfinished destinations no longer interfere with a following link. A closing backtick restores the full code span across updates.
- A link that fills a bold or italic span keeps its style while the closing stars arrive, including when the destination contains stars. A preceding code span or formula no longer exposes a pending destination. Whole-line bold links keep their heading level and any trailing colon.
- Table cells accept escaped pipes, including in code spans. A header and separator with outer pipes can form a one-column table.
- The older block parser and TypeScript stream support these [rules](docs/SYNTAX.md#links-and-tables-in-documents) with `extendedMarkdown: true`. Their defaults and the 0.1.0 rollback behavior are unchanged.

### Added

- **Changes of version 2,** in both languages. With `changeVersion: 2`, a growing table row or list item sends its new text and not the whole row or item. For 16,384 characters in one cell, one at a time, that is 1.77 MB in place of 404.5 MB (1.64 MB in place of 404.6 MB for a list item). `applyAnswerChange` and Swift `apply` read both versions, and the snapshots are the same. The default stays version 1, whose JSON is unchanged. [Changes of version 2](docs/API.md#changes-of-version-2) · [How to turn it on](docs/MIGRATION.md#send-changes-of-version-2)
- **JSON Schema** for version 2 changes: `@phil8-li/open-answer-markdown/schema/change-v2`.
- **`writeAnswerMarkdown`** in TypeScript and Swift serializes blocks or nodes back to Markdown that parses to the same blocks, lengthening fences around inner backticks and escaping pipes in table cells. Both languages write the same text. [API](docs/API.md#write-and-reuse-blocks)
- **`reuseAnswerBlocks`** in TypeScript and Swift replaces equal new blocks (or snapshot nodes, preserving keys) with the previous objects so `===` and memoized views skip unchanged blocks. After one edit in 500 blocks, 499 keep the same object.
- **More syntax in documents,** in both languages, and in the older block parser and the TypeScript stream with `extendedMarkdown: true`. Their defaults and `legacyFences` are unchanged. [Rules](docs/SYNTAX.md#more-syntax-in-documents)
  - `***a***` is one bold and italic run, without stars that stay in the text.
  - In documents, a line that is only `$$x$$` is a formula block (`code` with `lang: "math"`). Inline `$$x$$` remains plain text.
  - Fences of tildes, `~~~`, with the same closing rule and data tags as fences of backticks.
  - A list mark without text (`-`, `*`, `•`, or an ordered number in an open list / `0.` / `1.`) is an empty item, `[{ text: "" }]`, instead of splitting the list.
  - Bare `https://` and `http://` addresses become links, excluding trailing sentence punctuation and unmatched closing parentheses. Links stay untrusted data.
- **Rewindable local parse points** in TypeScript and Swift for open table rows, open list items, open headings, open link destinations, and unclosed openers, verified by `test-open-tail.mjs`, `test-limits-linear.mjs`, `test-syntax-extended.mjs`, `test-change-v2.mjs`, `test-codec-reuse.mjs`, `scripts/bench-open-tail.mjs`, and matching Swift suites.
- **Verbatim README quick-start install check** inside `scripts/check-consumer.mjs` (`npm run test:integration`): extracts the first JavaScript block from `README.md`, installs the packed archive offline in an empty folder, runs `quickstart.mjs`, and checks its stdout against the README output block.
- **Front-door install and README parity check** (`npm run test:front-door`, `scripts/check-front-door.mjs`, `test-front-door.mjs`, `.github/workflows/front-door.yml`): installs from the `README.md` codeload address into an empty folder, runs the verbatim quick start, probes every README symbol, option, member call, `It does` row and `The ideas` bullet, and checks the shared extended-syntax, cut and write fixtures against it.
- **Nightly cross-language TypeScript/Swift parity fuzzer** (`scripts/parity-fuzz.mjs`, `test-parity-samples.mjs`, `Tests/AnswerMarkdownTests/ParitySamplesTests.swift`, `Tests/AnswerMarkdownTests/parity-samples.json`, `.github/workflows/nightly-parity.yml`): runs randomized documents, surrogate-safe cuts, `sync` edits, bidirectional v1/v2 change replay, writer and reuse checks on a daily schedule, captures every unique divergence (shrinking within its shrink budget while preserving remaining distinct divergences unshrunk, with true divergence totals), and uploads the `parity-samples` workflow artifact for committing to `Tests/AnswerMarkdownTests/parity-samples.json`.
- **Swift 6 / SwiftUI real-phone benchmark harness** in [`examples/phone-benchmark/`](examples/phone-benchmark/README.md) for wide streaming tables (time, `phys_footprint` memory, late frames, and Instruments Energy Log steps; no physical phone numbers recorded yet).

### Changed

- **README Quick Start** explicitly distinguishes `answer.append(delta)` (new characters only) from `answer.sync(fullText)` and the 0.1.0 callable `stream(fullText)` (full text so far).
- **Swift `Prose.tail` ownership:** detaches stored parse state before updating so growing open runs append in place without per-update array copies, and preserves open-run state across newlines.
- **The shipped JavaScript has no comments.** `npm run build` keeps them in the type declarations, so editors still show them.
- The validator, the engine, the receiver, the writer, the reuse helper and the content readers share common block-shape and scanning helpers in the internal file `src/answer-shape.ts`; `parseAnswerChart`, `splitBold`, `ownBlock` and `fenceFacts` also share internal helpers, saving 480 compressed bytes before adding the linear slow-case fixes. Public exports are unchanged, and so are results and errors for valid blocks. Only a malformed block that an app builds by hand can give another result in `applyAnswerBlockPatches`; [`validateAnswerBlocks`](docs/API.md) finds such a block.
- **Compressed JS code budget** in `scripts/check-consumer.mjs` and `docs/TESTING.md` is `46,000` bytes (measured `45,706` bytes with Node 24); archive budget remains `60,000` bytes.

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
