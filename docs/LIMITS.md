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

An update does not read finished blocks again. Single long open table rows, open list items, open ATX headings, paragraphs or continuation lines starting with unclosed `**`, open link destinations, and unclosed openers followed by completed inline spans now advance from rewindable local parse points in both TypeScript and Swift, keeping `parsed` and `reparsedChars` linear in line length.

These cases still read or send more than the new text:

- Repeated `[a` chunks are quadratic. Each new `[` makes the previous one visible again, changing text already shown.
- **Degenerate unclosed markers without a completed span:** an unclosed `**` followed by repeated `[x] ` (no closed span) or repeated `a\* `, an unclosed backtick or `[` followed by repeated bare `*`, or an unclosed backtick followed by `$` in document mode (linear in `createAnswerMarkdownStream`). At 8 KB in pieces of 1 character, these remain quadratic (~22M to 33.6M units read, ~4x per doubling); `**` + repeated `[x] ` is also ~1.45x slower in wall-clock time at 4 KB in TypeScript (and ~1.3x slower at 16 KB in Swift) than in 0.2.0.
- **Open link destination followed by stop markers:** `[x](https://` followed by repeated `*`, backticks, or `$` stays quadratic in TypeScript; in Swift, `*` stays linear outside heading-candidate paragraphs, while backticks, `$`, and `\` remain quadratic.
- **Adjacent-block transitions and trailing spaces:** a long open list item directly after an unseparated paragraph (`intro\n- ` + text in TypeScript; linear in Swift), text directly after a table row before its first pipe, `#` alone on a line (`#\n` + long text in both TypeScript and Swift), and long runs of trailing spaces on open lines.
- **Wire JSON and cell copies for one very long open row or item:** `children` ops in schema v1 still carry the whole open row or list item on each update (and wide rows with many cells copy and freeze the cell array), so wire bytes for a single growing row remain quadratic in both languages until schema v2 adds cell-level `text` ops.
- **`stream(text)`, the callable of 0.1.0**, copies the whole answer. Use a document, or `append`.
- **The first read of `nodes` or `blocks`** after an update makes a new list. If a server only sends changes, it does not need to read them.
- **`reuseAnswerBlocks`** reads both answers. After one edit it compares each block at most twice. With more edits it also reads the blocks between the first and the last edit one time more.
- **`includeRanges`** turns off the reuse of blocks after an edit.
- **Swift, a `text` change with characters outside ASCII:** the receiver counts the units of that one string. This takes about 0.2 ms for 100 KB and 2 ms for 1 MB on a development machine.

## What your app must do

Blocks come from a model or a person. Treat them as untrusted data.

- **Links.** `href` is the text that was written, also `javascript:` and `data:`. Allow only schemes that you list, such as `https:`, `http:` and `mailto:`.
- **References.** `ref`, the IDs of `context`, and the `id` of an `embed` are only names. Check for each one if this person may open it.
- **`tools`, `options` and `insights`** describe something. Never run a tool because an answer names it.
- **Text.** Insert it as text, never as HTML.
- **Storage and transport** are yours. The package has no network, no storage, no telemetry and no log.
