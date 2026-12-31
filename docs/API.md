# API

Every public name of version 0.2.0. Programs that use them are in [Examples](EXAMPLES.md). [Error codes and limits](LIMITS.md)

| You want to | TypeScript | Swift |
| --- | --- | --- |
| Follow an answer that arrives | `createAnswerDocument` | `AnswerDocument` |
| Read a stored answer | `parseAnswerDocument` | `parseAnswerDocument` |
| Send a long table row or list item in small changes | `changeVersion: 2` | `changeVersion: .v2` |
| Show an answer that another process parses | `emptyAnswerSnapshot`, `applyAnswerChange` | `AnswerSnapshot()`, `apply` |
| Find citations, formulas, tasks, callouts, diffs | `readAnswerContent`, `readAnswerInline`, `readTaskItem` | The same names |
| Edit blocks, and write them as Markdown | `writeAnswerMarkdown` | The same name |
| Keep the old objects of blocks that did not change | `reuseAnswerBlocks` | The same name |
| Get only blocks, as in 0.1.0 | `parseAnswerMarkdown`, `createAnswerMarkdownStream` | `parseAnswerMarkdown` |

The package has four entries: `@phil8-li/open-answer-markdown`, and the JSON Schemas (draft 2020-12) `@phil8-li/open-answer-markdown/schema/v1` for blocks, `@phil8-li/open-answer-markdown/schema/change-v1` for snapshots and changes, and `@phil8-li/open-answer-markdown/schema/change-v2` for changes of version 2. It is an ES module without side effects when it loads.

All positions and lengths count UTF-16 units, in both languages.

## Documents

```ts
function createAnswerDocument(options?: AnswerDocumentOptions): AnswerDocument
function createAnswerDocument(options: AnswerDocumentOptionsV2): AnswerDocument<AnswerChangeV2>
function parseAnswerDocument(text: string, options?: AnswerDocumentOptions): AnswerSnapshot
```

Use one document for each answer. `parseAnswerDocument` reads a complete answer: finished, at revision 1.

| `AnswerDocument` | What it does |
| --- | --- |
| `append(delta)` | Adds new text. Returns an `AnswerChange`. |
| `sync(text)` | Takes the full text. If it only grew, it is an append. If not, it is a rewrite around the first and last difference. It opens a finished document again. Returns an `AnswerChange`. |
| `finish()` | Reads the end as final, shows held text and settles every node. Returns an `AnswerChange`. A second call changes nothing. |
| `snapshot()` | An `AnswerSnapshot`, deeply frozen. The same object until something visible changes. The list of nodes is made when you first read it. |
| `stats()` | An `AnswerDocumentStats` with numbers, see below |

A call that throws changes nothing, so you can make the same call again.

| `AnswerDocumentOptions` | Default | Meaning |
| --- | --- | --- |
| `acceptReference(id)` | IDs that match `/^(?:doc\|person\|plugin)-[A-Za-z0-9._:-]{1,128}$/` | May this ID of a `context` fence appear? |
| `customFences` | none | An `AnswerFenceParser` for each tag of your own |
| `maxChars` | 16,777,216 | The longest text. The document reads it once, when you create it. |
| `changeVersion` | `1` | `2` gives [changes of version 2](#changes-of-version-2). With `2`, the type of the options is `AnswerDocumentOptionsV2`. Another value throws a `RangeError`. The document reads it once. |

| `AnswerDocumentStats` | Meaning |
| --- | --- |
| `revision` | The revision of the snapshot |
| `chars`, `held` | Length of the text, and how much of its end waits |
| `nodes`, `settled` | Number of nodes, and how many of them are final |
| `parsed` | Units read in total. Small pieces still exceed `chars` during short-prefix warmup or syntax rewinds (in pieces of 64 characters about 1 to 2 times `chars`, in single characters about 6 to 10 times on short-line tables and lists). [Values](PERFORMANCE.md#work-for-each-character) |
| `rewrites` | Calls of `sync` with a text that did not only grow |

### Callbacks

```ts
type AnswerFenceParser = (body: string, tag: string) => AnswerBlock | null | undefined
```

- `acceptReference` sees complete, non-blank lines only. In a document it sees each line once until a rewrite.
- A fence parser gets **closed** fences only, with line ends as LF. In a document it runs once for each fence until a rewrite. Its tag must match exactly, also in case. The five [built-in tags](SYNTAX.md#fences) always win.
- If a fence parser returns nothing, throws, or returns a block that is not valid for schema v1, the fence is shown as code.
- If `acceptReference` throws, the call throws the same error and changes nothing.
- A callback that updates its own document gets the error `recursive`.
- Callbacks are your code. They are not isolated.

## Snapshots and nodes

`AnswerSnapshot` is `{ v: 1, revision, finished, withheld, nodes }`. `withheld` counts the references that `acceptReference` rejected.

| `AnswerNode` | Meaning |
| --- | --- |
| `key` | A string that is unique in the document and stays the same while the block grows. It is the offset where the block started, and `.n` after it when the `n`-th rewrite made the node. |
| `settled` | `true`: no later `append` changes this node. `false`: its content and its type can change. |
| `block` | A [block](#blocks), valid for schema v1 |
| `indent` | Columns before the first line. Absent when 0, and on lists. |
| `marks` | On lists only: an `AnswerItemMark` `{ indent, number? }` for each item, with the number as it was written |
| `info` | The full text after the opening backticks or tildes, when it says more than the language or the tag |
| `dropped` | Entries of a data fence that were not valid. Absent when there are none. |

The same text gives the same nodes and keys, however it was cut. After a restart you get the same keys if there was no rewrite before it.

## Changes

```ts
const emptyAnswerSnapshot: AnswerSnapshot // revision 0
function applyAnswerChange(snapshot: AnswerSnapshot, change: AnswerChange | AnswerChangeV2): AnswerSnapshot
function answerSnapshotBlocks(snapshot: AnswerSnapshot): AnswerBlock[]
const ANSWER_CHANGE_VERSION: 1
class AnswerDocumentError extends Error { code: AnswerDocumentErrorCode }
```

`applyAnswerChange` returns a new snapshot that shares each node, row and item that did not change. It checks the change completely. If it throws an `AnswerDocumentError`, the snapshot that you have is still right. A change that you already applied (`to <= revision`) returns the same snapshot. `answerSnapshotBlocks` returns independent v1 blocks that you may edit.

`AnswerChange` is `{ v: 1, from, to, ops, finished?, withheld? }`. `to` is `from + 1`, or equal to `from` when nothing changed. `finished` and `withheld` are there only when they change. Each `AnswerChangeOp` counts positions after the ops before it:

| Op | Fields | Meaning |
| --- | --- | --- |
| `splice` | `at`, `remove`, `nodes` | Remove nodes at `at`, then insert. A node that comes back with the same key is an update. |
| `children` | `at`, `keep`, `add`, `marks?` | In an open block, keep the first runs, items or rows, and add an `AnswerChild` for each new one. `marks` goes with `add` on lists. |
| `text` | `at`, `run?`, `keep`, `add` | Keep the first units of a code block, or of run number `run`, and add text. |
| `settle` | `at`, `count` | Mark nodes as final. |

A change to a settled node, after `sync`, is always a `splice`. Send changes as JSON.

### Changes of version 2

In version 1 a table row or a list item is the smallest part of a table or a list. So while one long row grows, each change has the whole row again. With `changeVersion: 2`, a document says where in the row or the item the text grows, and sends only the new text:

```json
{"v":2,"from":5,"to":6,"ops":[{"op":"text","at":0,"row":0,"cell":1,"run":0,"keep":4,"add":"!"}]}
```

An `AnswerChangeV2` has the same fields as an `AnswerChange`, with `v: 2` on every change. An `AnswerChangeOpV2` is one of the four ops above, or `children` or `text` with a place:

| Place | `children` keeps and adds | `text` changes |
| --- | --- | --- |
| `item` | Runs of that list item | Run `run` of that item |
| `row` | Cells of that table row. Each new cell is a list of runs. | |
| `row`, `cell` | Runs of that cell | Run `run` of that cell |

`row` counts from the first row after the header. An op with a place has no `marks`, and it cannot leave an item or a cell without a run. The snapshot after each change is the same as with version 1, and it keeps `v: 1`.

`applyAnswerChange` and Swift `apply` read both versions. A receiver that is older than this option throws `version`, so [update the receivers first](MIGRATION.md#send-changes-of-version-2). [Example](EXAMPLES.md#a-long-row-in-small-changes)

## Write and reuse blocks

```ts
function writeAnswerMarkdown(blocks: readonly (ReadonlyAnswerBlock | AnswerNode)[]): string
function reuseAnswerBlocks(previous: readonly ReadonlyAnswerBlock[], next: readonly ReadonlyAnswerBlock[]): ReadonlyAnswerBlock[]
function reuseAnswerBlocks(previous: AnswerSnapshot, next: AnswerSnapshot): AnswerSnapshot
```

Both are pure: they change nothing that you give them. [A program that uses both](EXAMPLES.md#edit-one-block-of-an-answer)

**`writeAnswerMarkdown`** gives the blocks as Markdown. If `parseAnswerDocument` gave the blocks, it reads the text as the same blocks again.

- Give it `snapshot.nodes` to keep the indents and numbers of list items too. The keys, `indent`, `info` and `dropped` of a node can be others.
- The text is not always the text that you parsed: `**Plan:**` alone on a line becomes `### **Plan:**`, and a list of `insights` becomes JSON.
- A fence is longer than each run of backticks in its text. A language with a backtick in it gets a fence of tildes. A pipe in a cell gets a backslash.
- The writer tries bare addresses in the complete inline text, including styles and neighbouring runs. If a link would change, the writer uses brackets where possible. After a literal `[`, it can keep a later address bare so the bracket stays in the text. For example, `[https://a.example](https://a.example)**b**` keeps its brackets.
- A code block with the tag of a data fence, such as `options`, gets a colon after the tag. So it stays code.
- Text that your app puts into a plain run is written as it is. The grammar cannot hide marks in it, so `2*3*4` is read as italic text. To find such a block, parse the text and compare the blocks.
- Two rare texts can change, because the blocks do not say what the parser removed or moved: a reference that ends in a star and then a space, `(ref:a* )`, before other marks, and a bold heading `**[…](…)**:` where the parser reads the start as plain text and puts the colon there.
- Read the text with the same options. If you have a fence parser for `js`, it also gets a code block that came from a fence `js:x`, because the block only says `js`.
- Fields that no text can say are not written: `prompt` of an options block, and `description`, `icon` and `accent` of an option.

**`reuseAnswerBlocks`** gives `next`, where each block that is equal to one of `previous` is that old object. So `===` finds what changed, and a view can skip the rest. In Swift the block has the storage of the old one.

- Equal is exact, for each UTF-16 unit. A key with the value `undefined` is the same as no key, and the order of keys does not matter.
- It finds blocks at another place too. One old object never stands at two places.
- With two snapshots, an equal node keeps its old key. A changed node between two equal ones keeps the key if it has the same type. The other values are those of `next`.
- For an answer that is still arriving use `sync`. It does the same and gives you the change.

## Content readers

```ts
function readAnswerContent(block: ReadonlyAnswerBlock): AnswerContent | null
function readAnswerInline(runs: readonly Readonly<AnswerRun>[], accept?: (id: string) => boolean): AnswerInline[]
function readTaskItem(item: readonly Readonly<AnswerRun>[]): { checked: boolean; runs: AnswerRun[] } | null
function answerListDepths(indents: readonly number[]): number[]
```

The readers never throw, never change their input and never load anything. [What they accept](SYNTAX.md#content-that-readers-find)

| `AnswerContent.kind` | Other fields |
| --- | --- |
| `callout` | `tone` (`note`, `tip`, `important`, `warning`, `caution`), `runs` without the mark |
| `footnotes` | `notes`: `{ id, runs }` for each |
| `math` | `source` without the marks |
| `diff` | `lines`: an `AnswerDiffLine` `{ sign, text }` for each. `sign` is `+`, `-`, a space, or `@` for headers. |
| `embed` | `embed`: an `AnswerEmbed` `{ id, kind, title, media?, bytes?, fallback? }` |

| `AnswerInline.kind` | Other fields |
| --- | --- |
| `run` | `run` |
| `citation` | `id`, `run`. With `accept`, an ID that it rejects stays a `run`. |
| `math` | `source`, `display` (`false` for `\(...\)`), `run` |

The texts of all `run` values together are the text that you gave. `answerListDepths` turns the `indent` of each item into a level from 0. If a list continues in the next node, join the marks of both before you call it.

## Blocks

`AnswerBlock` is a plain object. This is schema v1, and version 0.2.0 did not change it.

| `type` | Fields |
| --- | --- |
| `p`, `quote` | `runs: AnswerRun[]` |
| `heading` | `level: 1 \| 2 \| 3`, `runs` |
| `list` | `items: AnswerRun[][]`, `ordered?: true` |
| `code` | `text`, `lang?` |
| `table` | `header: AnswerRun[][]`, `rows: AnswerRun[][][]` |
| `divider` | |
| `chart` | `AnswerChart`: `title`, `kind`, `labels: string[]`, `series: { label, values: number[] }[]` |
| `options` | `options: AnswerOption[]`: `label`, `prompt`, `recommended?`, `rationale?`. A fence parser can also set `description`, `icon`, `accent`, and `prompt` on the block. |
| `insights` | `items: AnswerInsight[]`: `label`, `value`, `description?`, `action?: { label, href }` |
| `tools` | `items: AnswerToolRun[]`: `tool`, `target?` |
| `context` | `refs: string[]` |

`AnswerRun` is `{ text, bold?, italic?, code?, link?, href?, ref? }`. An absent flag means `false`.

`chart.kind` can be an array with one name, `["bar"]`, because 0.1.0 accepted it. Use `String(block.kind)`. In Swift, `kind` is always a string.

```ts
function parseAnswerChart(source: string): AnswerChart | null
function answerBlockIsObject(block: AnswerBlock): boolean // table, chart, options, insights
function validateAnswerBlocks(blocks: unknown): AnswerBlockValidationResult
const ANSWER_BLOCK_SCHEMA_VERSION: 1
```

`validateAnswerBlocks` never throws. It returns `{ valid, schemaVersion, errors }`, with an `AnswerBlockValidationError` `{ path, message }` for each error. Use it for blocks from a store or another process. `AnswerBlockSchemaVersion` is the type of the version.

## Blocks without a document

The API of version 0.1.0. It has no keys and no settled flag, and a patch carries the whole changed block.

```ts
function parseAnswerMarkdown(text: string, options?: AnswerMarkdownOptions): AnswerBlock[]
function createAnswerMarkdownStream(options?: AnswerMarkdownOptions): IncrementalAnswerMarkdownStream
function applyAnswerBlockPatches(target: AnswerBlock[], patches: readonly AnswerBlockPatch[]): AnswerBlock[]
```

```js
import { applyAnswerBlockPatches, createAnswerMarkdownStream, parseAnswerMarkdown } from "@phil8-li/open-answer-markdown"

const stream = createAnswerMarkdownStream({ streaming: true, includeRanges: true })
const visible = []
for (const delta of ["# Plan\n\n", "Check **lat", "ency**."]) {
  applyAnswerBlockPatches(visible, stream.append(delta).patches)
}
console.log(visible[1].range)

// When the answer is complete, parse it once without `streaming`.
console.log(parseAnswerMarkdown("# Plan\n\nCheck **latency**.").length)
```

```text
{ startOffset: 8, endOffset: 26, startLine: 3, endLine: 3 }
2
```

| `AnswerMarkdownOptions` | Default | Meaning |
| --- | --- | --- |
| `streaming` | `false` | Close open marks at the end, as [while text arrives](SYNTAX.md#text-inside-a-block) |
| `acceptReference`, `customFences` | as above | The stream asks again in later updates while the fence is open. |
| `includeRanges` | `false` | Put an `AnswerSourceRange` on each block: `startOffset`, `endOffset` (exclusive), `startLine`, `endLine` (both from 1). It is not enumerable, so JSON and schema v1 do not have it. |
| `legacyFences` | `false` | Close fences by [the rule of 0.1.0](MIGRATION.md#the-fence-rule) |
| `extendedMarkdown` | `false` | Use the [link and table rules](SYNTAX.md#links-and-tables-in-documents) and [extended syntax](SYNTAX.md#more-syntax-in-documents) of documents (`***bold italic***`, `~~~` fences, empty list items and bare `http://`/`https://` links; one-line `$$x$$` stays documents-only). `legacyFences: true` overrides this option. |

| `IncrementalAnswerMarkdownStream` | Input | Result |
| --- | --- | --- |
| `append(delta)`, `pushDelta(delta)` | New text | `AnswerMarkdownUpdate` |
| `diff(text)`, `patch(text)` | Full text | `AnswerMarkdownUpdate` |
| `push(text)` | Full text | Frozen blocks |
| `stream(text)`, the type `AnswerMarkdownStream` | Full text | Independent blocks that you may edit. This copies the whole answer. |
| `stats()` | | `AnswerMarkdownStats`: `chunks`, `settledBlocks`, `invalidations`, `reparsedChars`, `totalChars` |

An `AnswerMarkdownUpdate` has `patches`, `settledCount` (the first blocks that no later `append` changes) and `blocks`, a frozen list of `ReadonlyAnswerBlock` that is made when you first read it. An `AnswerBlockPatch` is `append`, `replace` or `truncate` with an `index`. Apply all patches in order. `applyAnswerBlockPatches` throws a `RangeError` for a wrong position; after a missed update, start again from the full text.

## Swift

`import AnswerMarkdown`. All types are values and `Sendable`. The names are the same as above, with these differences:

| Swift | Notes |
| --- | --- |
| `AnswerDocument(options:)` | A struct. `append(_:)` and `sync(_:)` are `throws`, `finish()` is not. `snapshot` is a property. A copy is a checkpoint that goes on by itself. |
| `AnswerDocumentOptions(acceptReference:customFences:maxUnits:changeVersion:)` | The closures are `@Sendable`. `maxUnits` is `maxChars`. `changeVersion` is an `AnswerChangeVersion`: `.v1` or `.v2`. |
| `parseAnswerDocument(_:options:)` | `throws` when the text is over `maxUnits` |
| `AnswerSnapshot()` | Revision 0. `init(json:)` and `json()` read and write JSON. `blocks` is the list of blocks. |
| `AnswerSnapshot.apply(_:)` | Changes the snapshot in place, or throws and leaves it as it was |
| `AnswerChange.init(json:)`, `json()` | JSON with the same strict rules as TypeScript. Wrong JSON throws `invalid`, and so does `json()` for a wrong block that your app made. |
| `AnswerNode` | `Identifiable`: `id` is `key`. `indent` and `dropped` are 0, and `marks` is empty, when TypeScript has no field. |
| `AnswerChangeOp`, `AnswerChildren`, `AnswerItemMark` | Enums and a struct for the ops above |
| `AnswerChange.version`, `AnswerChange.places` | `places[i]` is the `AnswerPlace` of `ops[i]`: `.item(_)`, `.row(_)` or `.cell(row:cell:)`. It is empty in version 1. In a row, `children` adds `.items`: the runs of each new cell. |
| `AnswerDocumentError` | `code` and `message` |
| `answerChangeVersion` | 1 |
| `AnswerContent`, `AnswerInline`, `AnswerDiffLine`, `AnswerEmbed` | The readers have the same names. `AnswerContent.Tone` and `AnswerContent.Footnote` are types of their own. |
| `AnswerBlock` | An enum: `paragraph`, `heading`, `list`, `quote`, `code`, `table`, `divider`, `options`, `insights`, `chart`, `tools`, `context` |
| `AnswerRun`, `AnswerOption`, `AnswerInsight`, `AnswerToolRun`, `AnswerChart`, `AnswerChartSeries` | Structs. `AnswerOption` has no `description`, `icon` and `accent`, and the block has no `prompt`: Swift drops them when it reads JSON. |
| `parseAnswerMarkdown(_:options:acceptReference:)`, `AnswerMarkdownOptions(streaming:legacyFences:extendedMarkdown:)` | The whole text on each call. Use `AnswerMarkdownOptions(extendedMarkdown: true)` for document link, table and extended syntax rules (bold italic, tilde fences, empty list items and bare links). There is no stream with patches, no `includeRanges` and no `customFences` here. |
| `parseAnswerChart(_:)`, `answerBlockIsObject(_:)` | As above |
| `writeAnswerMarkdown(_:)`, `reuseAnswerBlocks(_:_:)` | Two functions each: for `[AnswerBlock]` and for `[AnswerNode]`, and for `[AnswerBlock]` and for `AnswerSnapshot`. The text is the same as in TypeScript. |
| `answerBlocksJSON(_:)` | The blocks as `[Any]` for `JSONSerialization` |

If you keep an old `snapshot`, or a copy of the document, the next update copies the lists that it changes.
