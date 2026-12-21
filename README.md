# Open Answer Markdown

Parse streaming Markdown into typed blocks in TypeScript and Swift. Includes tables, charts, a versioned block schema, and 122 shared test cases (117 baseline fixtures plus Unicode report, bold-span, and pie array-kind regressions).

[![Tests](https://github.com/phil8-li/open-answer-markdown/actions/workflows/test.yml/badge.svg)](https://github.com/phil8-li/open-answer-markdown/actions/workflows/test.yml) · [MIT License](LICENSE)

## Quickstart

Use Node.js 22 or newer (tested in CI on Node 24) and npm.

```sh
git clone https://github.com/phil8-li/open-answer-markdown.git
cd open-answer-markdown
npm ci
npm run typecheck
npm test
node example.mjs
npm run bench
```

## Try TypeScript

The parser handles inline marks, headings, lists, quotes, tables, dividers, code fences, and structured data fences (`chart`, `options`, `insights`, `tools`, `context`). It supports a deterministic subset of Markdown shared across TypeScript and Swift. To use the built package in another project, install it from npm or run `npm install /path/to/open-answer-markdown`.

```ts
import {
  ANSWER_BLOCK_SCHEMA_VERSION,
  createAnswerMarkdownStream,
  parseAnswerMarkdown,
  validateAnswerBlocks,
} from '@phil8-li/open-answer-markdown'

const stream = createAnswerMarkdownStream({
  streaming: true,
  acceptReference: (id) => id.startsWith('doc-'),
})

stream('A **part')
stream('A **partial** result')

// Call parseAnswerMarkdown without streaming once the response finishes.
const finalBlocks = parseAnswerMarkdown('A **partial** result')
const check = validateAnswerBlocks(finalBlocks)
console.log(ANSWER_BLOCK_SCHEMA_VERSION, check.valid)
```

Pass the full accumulated string on each `stream(text)` call. Settled blocks cached by `createAnswerMarkdownStream` are deep-cloned before returning, so mutating returned blocks never corrupts subsequent parses. If an earlier settled line changes or truncates (`!text.startsWith(settledText)`), the stream automatically invalidates its cache and re-parses cleanly from the start.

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

### Exports (TypeScript)

- `parseAnswerMarkdown(text: string, options?: AnswerMarkdownOptions): AnswerBlock[]`
  - `options.streaming?: boolean` (default `false`): heals incomplete trailing inline bold/italic/code marks and pending links in the active tail only (last paragraph, last list item, active quote, or unfinished last table cell).
  - `options.acceptReference?: (id: string) => boolean`: predicate filtering entries in `context` fences. Defaults to `/^(?:doc|person|plugin)-[A-Za-z0-9._:-]{1,128}$/`. Supply the same predicate for incremental and settled parses.
- `createAnswerMarkdownStream(options?: AnswerMarkdownOptions): (text: string) => AnswerBlock[]`
  - Incrementally caches settled blocks at complete blank lines, closed code/special fences, dividers, and non-pipe headings.
  - Returns deep-cloned settled blocks concatenated with freshly parsed tail blocks.
  - Automatically resets its internal cache when `text` no longer starts with the previously settled prefix (e.g. mid-stream edits or truncation).
- `parseAnswerChart(source: string): AnswerChart | null`
  - Validates JSON chart payloads: non-blank `title` (`<= 240` UTF-16 units), canonical `String(kind)` in `bar | line | area | pie`, `1..200` non-blank `labels` (`<= 240` UTF-16 units each), `1..12` `series` with non-blank `label` (`<= 240` UTF-16 units) and finite numeric `values` matching `labels.length`; canonical `"pie"` charts (including legacy single-element array form `["pie"]`) must have exactly 1 series with non-negative values.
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
- **Mid-stream rewrite or truncation**: `createAnswerMarkdownStream` detects prefix divergence (`!text.startsWith(settledText)`), clears its cache, and re-parses from line 0 with zero stale blocks.
- **Schema validation**: call `validateAnswerBlocks(blocks)` before persisting or crossing process boundaries; inspect `result.errors` (`path`, `message`) to recover or reject invalid payloads.

### Security & Host Responsibility

Treat all parsed output as untrusted data:

- **Validate URL schemes in the host**: `AnswerRun.href` and `AnswerInsight.action.href` preserve raw Markdown link destinations (including potentially unsafe schemes such as `javascript:` or `data:`). Hosts MUST validate URLs against an explicit scheme allowlist (e.g. `https:`, `http:`, `mailto:`) before rendering clickable links.
- **Authorize opaque references in the host**: `AnswerRun.ref` (`[label](ref:id)`) and `context` fence IDs are opaque identifiers. Filter allowed IDs with `acceptReference` and resolve documents strictly through host authorization.
- **Never execute `tools` or `options` blocks**: `tools` and `options` blocks are inert UI descriptions only.

## Benchmarks & Differential Corpus

Run `npm run bench` (or `node bench.mjs`) to measure incremental streaming of a 100 KiB document after warmup (Node v24.23.0 on Linux x64, 200 chunks, 25 measured runs after 5 warmups):

- **Mixed Unicode 100.4 KiB report (1,566 blocks)**: incremental per-chunk **p50 0.235 ms / p95 0.552 ms**, full stream **p50 56.324 ms / p95 79.930 ms** (~4.0x faster than naive full re-parse per chunk at p50 226.020 ms).
- **Back-to-back closed code fences 100.0 KiB (425 blocks, no blank lines)**: incremental per-chunk **p50 0.047 ms / p95 0.092 ms**, full stream **p50 9.574 ms / p95 14.158 ms** (~4.3x faster than naive full re-parse at p50 40.714 ms).

Generate a deterministic JSON differential corpus with `node scripts/generate-corpus.mjs --count 250 --out /tmp/corpus.json` (also exercised automatically inside `npm test`).

## License

Released under the [MIT License](LICENSE).

## Maintainer handoff

Read the [handoff](docs/HANDOFF.md), [requirements](docs/REQUIREMENTS.md), [roadmap](docs/ROADMAP.md), and [test guide](docs/TESTING.md).
