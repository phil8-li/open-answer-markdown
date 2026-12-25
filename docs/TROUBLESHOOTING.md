# Troubleshooting

## The answer on the screen

| Symptom | Cause | Fix |
| --- | --- | --- |
| The last words, a table or a code block are missing | They [wait](SYNTAX.md#what-a-document-adds), and nobody called `finish()` | Call `finish()` when the text ends, also after an error or a stop by the person. `stats().held` shows how much waits. |
| A client stops at an old state, without an error | The server made a new document. Its revisions start again at 1, so the client takes them for old changes. | Send a snapshot as the first message of each connection. [Example](EXAMPLES.md#a-server-that-parses-and-clients-that-only-draw) |
| `gap` | A change got lost or came in the wrong order | Ask for a snapshot. Do not skip the change. |
| `invalid` for good data | The transport changed it, or a field was added | Send the JSON of the change as it is. Unknown fields are not allowed. |
| Rows jump, or a selection gets lost | The view uses the position as key, or draws each block again | Use `node.key`, and skip a block when `node.block` is the same object |
| Italics or bold until the next words come | An open mark counts as closed while text arrives | This is how it works. It is right after `finish()`. |
| `[1]`, `\(x\)`, `- [x]` or `[!NOTE]` as plain text | The view does not call the readers | [Citations, formulas, tasks and callouts](EXAMPLES.md#citations-formulas-tasks-and-callouts) |
| A list starts at 1 again after a code block | A block has no start number | Use `node.marks[0].number` |

## Data fences and references

| Symptom | Cause | Fix |
| --- | --- | --- |
| A chart appears as code | The JSON is not complete or not valid | While it arrives, wait. Then test the text with `parseAnswerChart`, and read the [limits of a chart](SYNTAX.md#fences). |
| Lines are missing in options or insights | They are not valid. `node.dropped` counts them. | Correct the [format](SYNTAX.md#fences) in your prompt |
| References are missing | `acceptReference` rejected them, or the default rule did: it accepts only `doc-`, `person-` and `plugin-` | Give your own `acceptReference`. `snapshot.withheld` counts them. |
| Your fence parser does not run | The tag is not exact, the fence is still open, or the tag is a built-in one | Compare the case. Built-in tags cannot be replaced. |
| Your fence parser runs, but the fence is code | It threw, or its block is not valid | Run `validateAnswerBlocks([block])` on its result |
| `recursive` | A callback calls its own document | Collect the work and do it after the call |

## Speed

| Symptom | Cause | Fix |
| --- | --- | --- |
| Each update takes longer as the answer grows | The app calls `stream(text)`, or in Swift parses all text again | Use a document and `append` |
| The parser is fast, but the page is slow | The view draws the whole table for each update | Reuse rows: [DOM](EXAMPLES.md#draw-in-the-dom), [React](EXAMPLES.md#react) |
| Swift copies a lot | The app keeps old snapshots or copies of the document | Release them before the next `append` |

Divide `stats().parsed` by `stats().chars` to see how often the parser read each character. Compare it with [the values for your size of pieces](PERFORMANCE.md#work-for-each-character): around 6 is right for a table in single characters, and too much in pieces of 64. If the number grows with the length of the answer, look at [what still grows](LIMITS.md#costs-that-still-grow). To read less, join the pieces that arrive within one frame before you call `append`.

## Install and build

| Symptom | Cause | Fix |
| --- | --- | --- |
| `createAnswerDocument` is not exported | Version 0.1.0 is installed | Install the commit in the [README](../README.md#install) |
| `npm test` fails in a clean checkout | An old Node, or no `npm ci` before it | Use Node 22 or newer, then `npm ci` |
| `test:integration` says `dist/... is out of date` | The source changed after the build | `npm run build`, and commit `dist/` |
| `test:integration` skips the check with 0.1.0 | The clone has no history | `git fetch --unshallow` |
| `swift test` says `Killed: 9` | A security tool stops programs that were built on this machine | Run it on another Mac or in CI, and report it as skipped |

If this does not help, [open an issue](https://github.com/phil8-li/open-answer-markdown/issues) with a short synthetic text, the pieces that you sent, and what you expected.
