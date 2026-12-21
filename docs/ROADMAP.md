# Roadmap

## P0 · Before integrating a change

Compare every prefix of a mixed Unicode fixture with a full streaming parse. Replace an earlier line and assert the cached prefix is invalidated.

- **Implementation:**
  - Immutable settled cache, mutable legacy snapshots and closed-fence / divider / non-pipe-heading settling in [`src/answer-markdown.ts`](../src/answer-markdown.ts) (`createAnswerMarkdownStream`, `parseAnswerLines`, `cloneAnswerBlock`).
  - Whole-line-bold heading fix (`^\*\*([^*]+)\*\*(:?)$`) in [`src/answer-markdown.ts`](../src/answer-markdown.ts) and [`Sources/AnswerMarkdown/AnswerMarkdownParser.swift`](../Sources/AnswerMarkdown/AnswerMarkdownParser.swift).
- **Tests:**
  - [`test.mjs`](../test.mjs): `every code-point and grapheme prefix of mixed Unicode report matches full streaming parse`, `replacing an earlier settled line invalidates the stream cache with zero stale blocks`, `createAnswerMarkdownStream isolates cached settled blocks from caller mutations`, `whole-line-bold heading does not capture lines with multiple bold spans`, `pipe-containing heading does not prematurely settle before a following table separator`.
  - Shared fixtures in [`Tests/AnswerMarkdownTests/cases.json`](../Tests/AnswerMarkdownTests/cases.json): `bold-multiple-spans-not-heading`, `unicode-report-settled`, `unicode-report-streaming-mid`.
- **Remaining limitations:**
  - Real-device web-vs-phone UI rendering is outside this parser-only repository; Swift parity on the new fixtures requires running `swift test` on macOS / Swift 6 (not compiled locally on Linux).

## P1 · Before enabling by default

Add an equivalent Swift reference policy without changing default results. Verify all 117 shared JSON cases plus invalid chart dimensions and incomplete fences.

- **Implementation:**
  - Swift `parseAnswerMarkdown(_:options:acceptReference:)` in [`Sources/AnswerMarkdown/AnswerMarkdownParser.swift`](../Sources/AnswerMarkdown/AnswerMarkdownParser.swift) (preserving default `isAnswerContextReference` policy).
  - Chart dimension and fence fallback validation in [`src/answer-chart.ts`](../src/answer-chart.ts), [`src/answer-markdown.ts`](../src/answer-markdown.ts), and [`Sources/AnswerMarkdown/AnswerMarkdownParser.swift`](../Sources/AnswerMarkdown/AnswerMarkdownParser.swift).
- **Tests:**
  - [`Tests/AnswerMarkdownTests/ParserTests.swift`](../Tests/AnswerMarkdownTests/ParserTests.swift): `testFixtures` (`>= 117` and exact count `122`), `testHostReferencePolicyInSettledAndStreamingModes`, `testMultipleBoldSpansOnOneLineAreNotHeading`, `testInvalidChartDimensionsAndIncompleteFences`.
  - [`test.mjs`](../test.mjs): all 122 shared fixtures (`shared cases.json includes all 117 baseline fixtures plus additions`), `the host can replace the context policy in both parsing modes`, `invalid chart dimensions and incomplete fences degrade cleanly without throwing`.
- **Remaining limitations:**
  - `swift test` could not be executed on Linux (no Swift toolchain installed locally); macOS CI (`macos-15` in [`.github/workflows/test.yml`](../.github/workflows/test.yml)) must confirm Swift compilation and test pass.

## P2 · Follow-up work

Publish a versioned block schema and a differential test corpus. Measure incremental parsing of 100 KiB after warmup.

- **Implementation:**
  - Versioned schema v1 (`ANSWER_BLOCK_SCHEMA_VERSION = 1`, `validateAnswerBlocks`) in [`src/schema.ts`](../src/schema.ts) and [`schema/answer-blocks.v1.json`](../schema/answer-blocks.v1.json) (shipped in `package.json` `files` and exported at `./schema/v1`).
  - Deterministic differential corpus generator in [`scripts/generate-corpus.mjs`](../scripts/generate-corpus.mjs).
  - 100/500 KiB streaming and retained-heap benchmark in [`bench.mjs`](../bench.mjs).
- **Tests & verification:**
  - [`test.mjs`](../test.mjs): `ANSWER_BLOCK_SCHEMA_VERSION, schema/answer-blocks.v1.json, and validateAnswerBlocks contract`, `deterministic differential corpus (250 cases): streaming vs full parse and schema validity`, plus per-fixture validation against both `validateAnswerBlocks` and `schema/answer-blocks.v1.json`.
  - Clean-directory tarball install check in [`.github/workflows/test.yml`](../.github/workflows/test.yml).
- **Remaining limitations:**
  - Swift does not yet ship an automated harness that consumes `scripts/generate-corpus.mjs` JSON output directly during `swift test` (can be added in a future Swift-side milestone once verified on macOS).
  - Legacy `chart.kind` single-element array coercion (`chart-kind-array-coercion`) is preserved in schema v1 for backward compatibility; stricter string-only normalization is deferred to a future v2 opt-in/schema bump.

For each milestone, link the implementation, tests, and remaining limitations. The list describes targets and does not certify completion.

## Incremental rendering and scale

- **Shipped in TypeScript:** [parser and stream](../src/answer-markdown.ts) with delta input, immutable snapshots, structural `append`/`replace`/`truncate` patches, source ranges, host custom fences, and per-stream metrics. The [default v1 schema](../schema/answer-blocks.v1.json) is unchanged.
- **Both parsers:** linear delimiter scans, Unicode-safe slicing, and table row fast paths. Swift keeps immutable static compiled Foundation patterns and a per-call parser.
- **Verification:** [Node tests](../test.mjs) compare replay at all fixture prefixes, same-length edits, and 10,000-block documents. [Swift tests](../Tests/AnswerMarkdownTests/ParserTests.swift) cover adversarial delimiters and Unicode tables. [Benchmark](../bench.mjs) compares a supplied previous build with each input mode.
- **Remaining work:** Swift incremental patches and range metadata are not part of the current Swift API. Evaluate native performance on macOS. Investigate incremental tokenization *inside* a single unbounded active block before promising bounded latency there. Full snapshots still require exact prefix comparison.
