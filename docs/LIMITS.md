# Limits and errors

## Error codes

An `AnswerDocumentError` has a `code`. Its message gives the cause and the next step, and never contains text of the answer. After every error, the document or the snapshot is as it was before the call.

| Code | Thrown by | Cause | What your app does |
| --- | --- | --- | --- |
| `limit` | `append`, `sync`, `parseAnswerDocument` | The text would be longer than `maxChars` (Swift `maxUnits`). `NaN` or a negative limit allows nothing. | Call `finish()` and tell the person that the answer was cut, or start a new document. |
| `finished` | `append` | The document is finished. | Call `sync` with the full text, or start a new document. |
| `recursive` | `append`, `sync`, `finish`, only TypeScript | A callback updated its own document. | Return from the callback first, then update. |
| `gap` | `applyAnswerChange`, `apply` | A change is missing or came in the wrong order. | Stop applying changes. Ask the sender for a snapshot and go on from it. |
| `version` | `applyAnswerChange`, Swift `init(json:)` | `v` of a change is not 1 or 2, or `v` of a snapshot is not 1. | Update the client. Until then, send v1 patches or blocks to it. |
| `invalid` | `applyAnswerChange`, `apply`, Swift `init(json:)` | A field, a position or a shape is wrong. In Swift, also broken JSON. | Drop the change, report the transport error, and ask for a snapshot. |

Other errors: broken JSON in TypeScript is a `SyntaxError` from `JSON.parse`; treat it as `invalid`. An error of your `acceptReference` comes out of the call unchanged. The stream of 0.1.0 throws an `Error` for an update from its own callback, and `applyAnswerBlockPatches` throws a `RangeError` for a wrong position.

A change shows its order and its shape, not who sent it. Protect the transport.

## What bad input gives

The parser does not throw because of the text. Unknown or broken syntax gives readable text:

| Input | Document | `parseAnswerMarkdown` |
| --- | --- | --- |
| A `chart` that is not valid | `code` with `lang: "chart"` | The same |
| `options`, `insights`, `tools` without a valid line | `code` with the tag as `lang` | No block |
| The same with some valid lines | The valid ones, and `dropped` | The valid ones |
| `context` without an accepted ID | No node, and `withheld` | No block |
| A fence that never closes | `code`, or the valid lines so far | The same |

A fence `options`, `insights`, `tools` or `context` without content gives no node.

## Sizes

| Limit | Value |
| --- | --- |
| Text of one document | 16,777,216 UTF-16 units, or your `maxChars` |
| Text that waits before it is shown | 1,024 units of one line. An ID in a `context` fence waits until its line is complete. |
| Positions, counts and revisions in a change | 0 to 9,007,199,254,740,991 |
| `chart.kind` in arrays, such as `[["bar"]]` | 500 levels in documents, snapshots and changes, in both languages. A chart with more is shown as code. The functions of 0.1.0 keep their limits: 512 in Swift, none in TypeScript. |
| Charts, attachments, citations | [Syntax](SYNTAX.md) |

There is no limit for the number of blocks and documents. A document holds the text and the nodes: about 11 MB for a paragraph of 1 MB, and about 27 MB for a table of 1 MB, [measured](PERFORMANCE.md#memory) in Node. Drop a document and its old snapshots when the answer is stored.

## Costs that still grow

An update does not read finished blocks again. One long open part is linear too, in characters read and copied, in both languages. This holds for ordinary text in table rows, list items, headings, quotes and paragraphs, for a new block after an open one, for trailing spaces, for link destinations and for bare addresses. It also holds for these marks, thousands of times without an end: `[a`, `*[`, and after an open `**` or backtick also `[x] `, `](`, `\(` and escaped stars. It holds for a line of only `-`, `*`, `_`, backticks or tildes, also when it opens or closes a fence, for a line of only digits, and for marks that never close after a bold or italic link with a star in its address. `test-limits-linear.mjs` and `LimitsLinearTests.swift` have the list of inputs that are checked up to 64 KB.

These cases still read or send more than the new text:

- **One very long open row or item in changes of version 1:** each `children` op has the whole open row or item again, so the bytes for one row grow with the square of its length, in both languages. [Changes of version 2](API.md#changes-of-version-2) send only the new text. In both versions a row with many cells, or an item with many runs, copies its list of cells or runs for each update.
- **`stream(text)`, the callable of 0.1.0**, copies the whole answer. Use a document, or `append`.
- **The first read of `nodes` or `blocks`** after an update makes a new list. If a server only sends changes, it does not need to read them.
- **The opening line of a fence with a language, and backticks after `**[` at the start of a line.** Here the output itself grows. Each change has the whole language of the fence, or the whole bold run, because the `[` before it comes and goes with each backtick. 4,096 characters, one at a time, gave 8.4 MB and 8.7 MB of JSON, in both versions of the changes. The parser reads that text again too.
- **A line in a fence that nobody can decide yet:** a line of only spaces, and a line of marks that is shorter than the opening line. Each update reads that line again.
- **A few other marks, thousands of times in one open paragraph, item or cell.** Each update reads again from the first mark that is still open. A test of 5,925 pairs, a start and a repeated text of one or two characters or a short span, found 25 in TypeScript and 44 in Swift that grow like this in a document. In both languages: `* ` after an open backtick or `[`, `\]` after an open `[`, and a backtick with `)` after `*[a](b*`. Only in TypeScript: escaped stars after `**[x](a*b)** `. Only in Swift: a backtick with `[x](y` after an open `[`, and `$ ` after `$$`.
- **`createAnswerMarkdownStream` without `extendedMarkdown`** has three more: marks after a bold link with a star in its address, a backtick with `[x](y` again and again, and marks that never close in a `#` heading. 4,096 characters of the slowest input took about 1 second in all, one character at a time. [Times](PERFORMANCE.md#marks-that-repeat)
- **`reuseAnswerBlocks`** reads both answers. After one edit it compares each block at most twice. With more edits it also reads the blocks between the first and the last edit one time more.
- **`includeRanges`** turns off the reuse of blocks after an edit.
- **Swift, a `text` change with characters outside ASCII:** the receiver counts the units of that one string, also inside a cell or an item. This takes about 0.2 ms for 100 KB and 2 ms for 1 MB on a development machine.

## What your app must do

Blocks come from a model or a person. Treat them as untrusted data.

- **Links.** `href` is the text that was written, also `javascript:` and `data:`. A document also makes links from bare `http://` and `https://` addresses in the text. Allow only schemes that you list, such as `https:`, `http:` and `mailto:`.
- **References.** `ref`, the IDs of `context`, and the `id` of an `embed` are only names. Check for each one if this person may open it.
- **`tools`, `options` and `insights`** describe something. Never run a tool because an answer names it.
- **Text.** Insert it as text, never as HTML.
- **Storage and transport** are yours. The package has no network, no storage, no telemetry and no log.
