# Limits and errors

## Error codes

An `AnswerDocumentError` has a `code`. Its message gives the cause and the next step, and never contains text of the answer. After every error, the document or the snapshot is as it was before the call.

| Code | Thrown by | Cause | What your app does |
| --- | --- | --- | --- |
| `limit` | `append`, `sync`, `parseAnswerDocument` | The text would be longer than `maxChars` (Swift `maxUnits`). `NaN` or a negative limit allows nothing. | Call `finish()` and tell the person that the answer was cut, or start a new document. |
| `finished` | `append` | The document is finished. | Call `sync` with the full text, or start a new document. |
| `recursive` | `append`, `sync`, `finish`, only TypeScript | A callback updated its own document. | Return from the callback first, then update. |
| `gap` | `applyAnswerChange`, `apply` | A change is missing or came in the wrong order. | Stop applying changes. Ask the sender for a snapshot and go on from it. |
| `version` | `applyAnswerChange`, Swift `init(json:)` | `v` is not 1. | Update the client. Until then, send v1 patches or blocks to it. |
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

An update does not read finished blocks again. These cases read more than the new text, in both languages:

- **The open line** of a list, a table or a heading, or directly after a list, a quote or a table: each update reads the line again. This happens in each normal row and item. It does not grow with the answer, but with the length of the line and with the number of pieces: a table with rows of 139 characters needs 72 characters read for each character in pieces of 1, and 2 in pieces of 64. [All values](PERFORMANCE.md#work-for-each-character). For one long line of 4 KB an update took 5 to 21 microseconds on a development machine (median, n = 300). For one line of 64 KB with updates of 64 characters, the parser reads 512 characters for each character of the text.
- **An opening mark that never closes**, such as one backtick, and then more marks: each update reads the paragraph again from the mark. Plain text after the mark does not cost this.
- **`stream(text)`, the callable of 0.1.0**, copies the whole answer. Use a document, or `append`.
- **The first read of `nodes` or `blocks`** after an update makes a new list. If a server only sends changes, it does not need to read them.
- **`includeRanges`** turns off the reuse of blocks after an edit.
- **Swift, a `text` change with characters outside ASCII:** the receiver counts the units of that one string. This takes about 0.2 ms for 100 KB and 2 ms for 1 MB on a development machine.

## What your app must do

Blocks come from a model or a person. Treat them as untrusted data.

- **Links.** `href` is the text that was written, also `javascript:` and `data:`. Allow only schemes that you list, such as `https:`, `http:` and `mailto:`.
- **References.** `ref`, the IDs of `context`, and the `id` of an `embed` are only names. Check for each one if this person may open it.
- **`tools`, `options` and `insights`** describe something. Never run a tool because an answer names it.
- **Text.** Insert it as text, never as HTML.
- **Storage and transport** are yours. The package has no network, no storage, no telemetry and no log.
