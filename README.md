# Open Answer Markdown

Open Answer Markdown is an MIT-licensed streaming Markdown parser for TypeScript and Swift. It turns partial replies into typed blocks for your own UI, including tables and charts, with no runtime package dependencies.

[Live demo](https://phil8-li.github.io/open-answer-markdown/) · [Setup guide](https://phil8-li.github.io/open-answer-markdown/setup.md) · [Compare approaches](https://phil8-li.github.io/open-answer-markdown/compare/) · [Markdown overview](https://phil8-li.github.io/open-answer-markdown/index.md) · [LLM index](https://phil8-li.github.io/open-answer-markdown/llms.txt)

[![Tests](https://github.com/phil8-li/open-answer-markdown/actions/workflows/test.yml/badge.svg)](https://github.com/phil8-li/open-answer-markdown/actions/workflows/test.yml) · [MIT License](LICENSE)

## Who is it for?

Use it for chat or report views where a web app and a Swift app need the same data from a reply. Both parsers share a versioned block schema and 139 test fixtures. TypeScript can also emit patches as text arrives; Swift parses the accumulated text. Your app renders the blocks, checks links and authorizes document access.

For ready-made HTML or full CommonMark coverage, choose a renderer or parser for that dialect instead.

## Quickstart

For TypeScript, use Node.js 22 or newer (CI uses Node 24) and npm. Run these commands from a new checkout:

```sh
git clone https://github.com/phil8-li/open-answer-markdown.git
cd open-answer-markdown && npm ci
npm run typecheck && npm test
node example.mjs
npm run bench
```

For Swift, run `swift test` in the checkout with Swift 6. See [Try Swift](#try-swift) and [Contributing](CONTRIBUTING.md).

## Try TypeScript

The parser handles inline marks, headings, lists, quotes, tables, dividers, code fences, and structured data fences (`chart`, `options`, `insights`, `tools`, `context`). It supports a deterministic subset of Markdown shared across TypeScript and Swift. To use the built package in a sibling npm project, run `npm install ../open-answer-markdown` from that project. See the [packed consumer check](docs/TESTING.md#distribution-check) to test the archive instead.

```ts
import {
  ANSWER_BLOCK_SCHEMA_VERSION,
  createAnswerMarkdownStream,
  parseAnswerMarkdown,
  validateAnswerBlocks,
} from '@phil8-li/open-answer-markdown'

const acceptReference = (id: string) => id.startsWith('doc-')
const stream = createAnswerMarkdownStream({ streaming: true, acceptReference })

stream('A **part')
stream('A **partial** result')

// Call parseAnswerMarkdown without streaming once the response finishes.
const finalBlocks = parseAnswerMarkdown('A **partial** result', { acceptReference })
const check = validateAnswerBlocks(finalBlocks)
console.log(ANSWER_BLOCK_SCHEMA_VERSION, check.valid)
```

`stream(text)` still takes the **full accumulated string** and returns independent, mutable blocks. Mutating them cannot corrupt the cache. For high-frequency updates, use one of the following APIs instead.

### Render only changed blocks (TypeScript)

```ts
import {
  applyAnswerBlockPatches, createAnswerMarkdownStream, type AnswerBlock,
} from '@phil8-li/open-answer-markdown'

const stream = createAnswerMarkdownStream({
  streaming: true,
  includeRanges: true,
  customFences: {
    thought: body => ({ type: 'quote', runs: [{ text: body }] }),
  },
})
const visible: AnswerBlock[] = []
for (const delta of ['# Plan\n\n', 'Check **lat', 'ency**.']) {
  const { patches } = stream.append(delta)
  applyAnswerBlockPatches(visible, patches) // mutates only changed positions
}
console.log(visible[1].range, stream.stats())

// A server correction is a full snapshot, NOT another delta.
const correction = stream.diff('# Plan\n\nCheck **memory**.')
applyAnswerBlockPatches(visible, correction.patches)
```

| Method | Input | Result |
| --- | --- | --- |
| `stream(text)` | Full text | Independent mutable `AnswerBlock[]` (legacy) |
| `stream.push(text)` | Full text | Frozen array sharing deeply frozen blocks |
| `stream.diff(text)` / `stream.patch(text)` | Full text | `AnswerMarkdownUpdate` |
| `stream.append(delta)` / `stream.pushDelta(delta)` | Only new characters | `AnswerMarkdownUpdate` |
| `stream.stats()` | None | Fresh metrics for this stream |

Each update contains `settledCount`, `patches` and a lazy, stable, immutable `blocks` snapshot. Skip `blocks` for patch-only work. Indices are zero-based relative to the previous call on **the same stream**, including any calls to `push` or the legacy callable. Apply every update in order: `append` adds a block at the end, `replace` changes one at its index, and `truncate` drops all blocks from its index onward. Unchanged positions emit nothing. `applyAnswerBlockPatches` returns the same mutable array, copies changed blocks and throws `RangeError` on an invalid position. For a missed update, rebuild from a fresh full parse or snapshot rather than replaying out of order.

Full text calls reject boundary mismatches quickly but must still compare the settled prefix exactly before reuse; arbitrary edits cannot safely be detected by sampling. Delta calls skip that comparison. The parser caches complete rows, list items, closed inline spans and ordinary code-fence text inside long active blocks. Ambiguous delimiters, structural changes and custom policies can still require a long reparse. Immutable snapshots materialize the block list and large run, row or item arrays on first access. The legacy callable deep-copies the entire tree, so use `append` rather than full mutable snapshots on long answers. `stats()` returns `chunks` (all text calls), `settledBlocks` (current), `invalidations` (settled-prefix resets), `reparsedChars` (cumulative input to the suffix parser), and `totalChars` (current document length). Counts use UTF-16 code units.

## Try Swift

Run `swift test` with Swift 6. Add the local package and link the `AnswerMarkdown` product.

```swift
import AnswerMarkdown

let settled = parseAnswerMarkdown("# Forecast\n\n- Rain")
let custom = parseAnswerMarkdown(
  "```context\nallowed\ndoc-1\n```",
  options: .init(streaming: true),
  acceptReference: { $0 == "allowed" }
)
```

Both TypeScript (`options.acceptReference`) and Swift (`parseAnswerMarkdown(_:options:acceptReference:)`) support host-defined reference policies in both streaming and settled modes while preserving the default policy when omitted.

The shared cases live in [cases.json](Tests/AnswerMarkdownTests/cases.json). Add a case with expected blocks before changing either parser.

## API, Outputs, Errors & Recovery

### Inline delimiters in both languages

An odd number of immediately preceding backslashes makes an inline star, backtick, opening or closing square bracket, or closing destination parenthesis literal. An even number permits matching. Backslashes stay in the returned text, label or destination; there is no unescaping or Unicode normalization. For example, `\*not italic\*` remains one plain run and `\[report](url)` is not a link. These are inline rules, not escapes for table separators or fence syntax.

Streaming mode won't invent italic emphasis after a Unicode letter, mark, number, emoji symbol or joiner, or before whitespace recognized by JavaScript `trim`. A line-initial `*` followed by whitespace and content still introduces a list item. Completed spans retain the existing grammar. For final output parse again with streaming disabled.

### Exports (TypeScript)

- `parseAnswerMarkdown(text: string, options?: AnswerMarkdownOptions): AnswerBlock[]`
  - `options.streaming?: boolean` (default `false`): heals incomplete trailing inline bold/italic/code marks and pending links in the active tail only (last paragraph, last list item, active quote, or unfinished last table cell).
  - `options.acceptReference?: (id: string) => boolean`: predicate filtering entries in `context` fences. Defaults to `/^(?:doc|person|plugin)-[A-Za-z0-9._:-]{1,128}$/`. Supply the same predicate for incremental and settled parses.
  - `options.includeRanges?: boolean`: attach `block.range` with zero-based UTF-16 `startOffset` (inclusive) / `endOffset` (exclusive) and one-based inclusive `startLine` / `endLine`. Ranges cover complete raw source lines, including indentation and internal CRLF but excluding the final line terminator. They are non-enumerable metadata: JSON and schema v1 are unchanged. Save metadata separately if needed across processes.
  - `options.customFences?: Record<string, AnswerFenceParser>`: trusted synchronous host callbacks `(body, tag) => AnswerBlock | null | undefined` for **closed** fences only. Exact, case-sensitive own keys match the first info token; built-ins always win. The body uses LF and excludes delimiters. Return a valid v1 block. Missing, throwing, malformed or declining callbacks and open custom fences fall back to ordinary code. Callbacks may run repeatedly: use pure functions and keep options fixed per stream. No callback is sandboxed. Never execute instructions from the input. Recursive updates on the same stream throw: an uncaught handler error falls back to code, while an `acceptReference` error propagates without committing the update.
- `createAnswerMarkdownStream(options?: AnswerMarkdownOptions): IncrementalAnswerMarkdownStream`
  - See [streaming methods](#render-only-changed-blocks-typescript). Settles complete blank lines, closed fences, dividers and non-pipe headings. Use a new instance per answer.
- `applyAnswerBlockPatches(target: AnswerBlock[], patches: readonly AnswerBlockPatch[]): AnswerBlock[]`
  - Applies `append`, `replace` and `truncate` in place to a mutable consumer array, not a frozen snapshot.
- `parseAnswerChart(source: string): AnswerChart | null`
  - Validates JSON chart payloads: non-blank `title` (`<= 240` Unicode code points), canonical `String(kind)` in `bar | line | area | pie`, `1..200` non-blank `labels` (`<= 240` Unicode code points each), `1..12` `series` with non-blank `label` (`<= 240` Unicode code points) and finite numeric `values` matching `labels.length`; canonical `"pie"` charts (including legacy single-element array form `["pie"]`) must have exactly 1 series with non-negative values.
  - **Legacy v1 array-kind compatibility & normalization:** To stay backward compatible with v1 fixtures (`chart-kind-array-coercion` and Swift `answerBlocksJSON`), `parseAnswerChart` and `schema/answer-blocks.v1.json` accept single-element arrays wrapping a canonical kind (e.g. `["bar"]`, `["pie"]`) and preserve the input value on the emitted block in TypeScript (`chart.kind`). Consumers reading raw JSON or TypeScript `AnswerChart` blocks should normalize with `String(block.kind)` before switching on the kind; Swift `AnswerChart.kind` is already normalized to a `String` while `answerBlocksJSON` preserves the original wire shape.
- `answerBlockIsObject(block: AnswerBlock): boolean`
  - Returns `true` for structured object blocks (`table`, `chart`, `options`, `insights`) and `false` for prose/metadata blocks.
- `ANSWER_BLOCK_SCHEMA_VERSION` (`1`) & `validateAnswerBlocks(blocks: unknown): AnswerBlockValidationResult`
  - Validates arbitrary data against v1 block invariants (including chart bounds and cross-field rules) without throwing, returning `{ valid, schemaVersion: 1, errors: { path, message }[] }`.
  - The JSON Schema (Draft 2020-12) is shipped at `schema/answer-blocks.v1.json` and exported as `@phil8-li/open-answer-markdown/schema/v1`.

### Output Block Types (`AnswerBlock`, schema v1)

| `type` | Shape |
| --- | --- |
| `p` | `{ type: "p", runs: AnswerRun[] }` |
| `heading` | `{ type: "heading", level: 1 \| 2 \| 3, runs: AnswerRun[] }` |
| `list` | `{ type: "list", ordered?: boolean, items: AnswerRun[][] }` |
| `quote` | `{ type: "quote", runs: AnswerRun[] }` |
| `code` | `{ type: "code", text: string, lang?: string }` |
| `table` | `{ type: "table", header: AnswerRun[][], rows: AnswerRun[][][] }` |
| `divider` | `{ type: "divider" }` |
| `options` | `{ type: "options", prompt?: string, options: AnswerOption[] }` |
| `insights` | `{ type: "insights", items: [AnswerInsight, ...AnswerInsight[]] }` |
| `chart` | `{ type: "chart", title: string, kind: "bar" \| "line" \| "area" \| "pie", labels: string[], series: { label: string, values: number[] }[] }` *(note: v1 preserves legacy single-element array kinds such as `["bar"]` at runtime; normalize via `String(block.kind)`)* |
| `tools` | `{ type: "tools", items: AnswerToolRun[] }` |
| `context` | `{ type: "context", refs: string[] }` |

`AnswerRun` has `{ text: string, link?: boolean, href?: string, bold?: boolean, italic?: boolean, code?: boolean, ref?: string }`.

### Errors & Caller Recovery

The parser is designed for untrusted or partially streamed LLM output and never throws on malformed Markdown or JSON:

- **Invalid or incomplete `chart` fence**: `parseAnswerChart` returns `null`, and `parseAnswerMarkdown` emits `{ type: "code", lang: "chart", text }` so callers can either render raw code or wait for the closing fence during streaming.
- **Invalid/empty `options`, `insights`, `tools`, or `context` fence**: malformed entries are dropped; if no valid items remain, no block is emitted.
- **Unclosed fences**: parsed to end of input (plain fences emit `code`, partial `chart` falls back to `code` with `lang: "chart"`, special fences emit any valid lines already received).
- **Mid-stream rewrite or truncation**: `createAnswerMarkdownStream` detects settled-prefix divergence on full text calls, clears its cache, and re-parses from line 0 with zero stale blocks.
- **Schema validation**: call `validateAnswerBlocks(blocks)` before persisting or crossing process boundaries; inspect `result.errors` (`path`, `message`) to recover or reject invalid payloads.

### Security & Host Responsibility

Treat all parsed output as untrusted data:

- **Validate URL schemes in the host**: `AnswerRun.href` and `AnswerInsight.action.href` preserve raw Markdown link destinations (including potentially unsafe schemes such as `javascript:` or `data:`). Hosts MUST validate URLs against an explicit scheme allowlist (e.g. `https:`, `http:`, `mailto:`) before rendering clickable links.
- **Authorize opaque references in the host**: `AnswerRun.ref` (`[label](ref:id)`) and `context` fence IDs are opaque identifiers. Filter allowed IDs with `acceptReference` and resolve documents strictly through host authorization.
- **Never execute `tools` or `options` blocks**: `tools` and `options` blocks are inert UI descriptions only.

## Benchmarks & Differential Corpus

`npm run bench` measures the current build. See [verification](docs/TESTING.md) to compare a previous build and sample retained heap. Example medians in ms on Linux x64, Node 24.23.0, 200 chunks, 3 warmups and 11 measured runs. Baseline `1649b96` has only the mutable callable. `diff` and `append` measure generating patches without materializing intermediate snapshots; the final AST is checked outside the timer. No UI rendering is included.

| Workload | Previous callable | Current callable | `push` | `diff` | `append` | Delta vs previous |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mixed 100 KiB · 1,566 blocks | 58.160 | 47.614 | 6.930 | 6.529 | 4.542 | 12.80× |
| Mixed 500 KiB · 7,740 blocks | 285.978 | 228.442 | 27.297 | 23.294 | 15.891 | 18.00× |
| Closed fences 100 KiB · 425 blocks | 9.484 | 2.527 | 1.318 | 1.132 | 0.727 | 13.04× |

The 500 KiB single-shot parse measured 12.824 → 10.181 ms (1.26×). These are workload-specific TypeScript measurements, not guarantees for Swift or every Markdown shape.

Run `node scripts/bench-active.mjs` for 256-byte continuations and a 16 KiB–1 MiB scaling curve. Generate a deterministic JSON differential corpus with `node scripts/generate-corpus.mjs --count 1000 --out /tmp/corpus.json` (also exercised automatically inside `npm test`).

## License

Released under the [MIT License](LICENSE).

## Maintainer handoff

Read the [handoff](docs/HANDOFF.md), [requirements](docs/REQUIREMENTS.md), [roadmap](docs/ROADMAP.md), and [test guide](docs/TESTING.md).
