# Open Answer Markdown handoff

Both the TypeScript parser (`options.acceptReference`) and the Swift parser (`parseAnswerMarkdown(_:options:acceptReference:)`) accept an optional reference predicate for `context` fences in streaming and settled modes while preserving the default policy when omitted. Supply the same predicate for incremental and settled parsing.

## Start here

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md), [roadmap](ROADMAP.md), and [verification steps](TESTING.md). Exercise `parseAnswerMarkdown(text, { streaming, acceptReference })`, `createAnswerMarkdownStream(options)`, `parseAnswerChart(source)`, and `validateAnswerBlocks(blocks)` before changing the implementation.

A report starts with a heading and arrives in pieces. Its table and chart must have the same final blocks on the web and on a phone.

## Latest verified state

- **Implementation commit:** `ba34d609eabf460da768388ae7f42ce57ab75f56` (branch `agent/open-answer-markdown`)
- **Environment:** Linux x64, Node.js `v24.23.0`, npm `11.21.3`
- **Commands verified:**
  - `npm run build` — passed; tracked `dist/` matches a fresh build (`test -z "$(git status --porcelain -- dist)"`).
  - `npm run typecheck` — passed (`tsc --noEmit`).
  - `npm test` — passed (**132 / 132**, up from 118 baseline: all 117 original `cases.json` fixtures + 5 new shared fixtures = 122, plus P0/P1/P2 unit tests and 250-case deterministic differential corpus).
  - `node example.mjs` — passed.
  - `npm run bench` — passed (100 KiB incremental streaming after warmup):
    - Mixed Unicode 100.4 KiB report (200 chunks, 1,566 final blocks): incremental per-chunk **p50 0.229 ms / p95 0.560 ms**, full stream **p50 54.983 ms / p95 78.758 ms** (vs naive full re-parse per-chunk p50 1.175 ms / p95 2.197 ms, total p50 235.065 ms; single-shot final parse p50 2.416 ms / p95 3.107 ms).
    - Back-to-back closed code fences 100.0 KiB (200 chunks, 425 final blocks, no blank lines): incremental per-chunk **p50 0.048 ms / p95 0.114 ms**, full stream **p50 10.363 ms / p95 17.971 ms** (vs naive full re-parse total p50 41.482 ms).
  - `npm pack --dry-run` — passed (14 files: `LICENSE`, `README.md`, `package.json`, `dist/*`, `schema/answer-blocks.v1.json`).
  - Clean `/tmp` tarball install — packed tarball into `/tmp`, initialized a fresh package outside the checkout, installed the `.tgz`, verified runtime imports (`parseAnswerMarkdown`, `createAnswerMarkdownStream`, `parseAnswerChart`, `answerBlockIsObject`, `ANSWER_BLOCK_SCHEMA_VERSION`, `validateAnswerBlocks`, and `@phil8-li/open-answer-markdown/schema/v1`) and strict TypeScript consumer compilation (`tsc --noEmit --strict --module NodeNext --moduleResolution NodeNext --skipLibCheck false`).
  - `node scripts/generate-corpus.mjs --count 50 --out /tmp/oam-corpus-check.json` — passed.

### Implementation notes

- **Cache mutation isolation & performance:** `createAnswerMarkdownStream` returns deep-cloned settled blocks and stores deep-cloned copies of newly settled blocks so mutating any returned block (including on the settling call or cache hits) never corrupts subsequent parses. A typed exhaustive `cloneAnswerBlock` (with `structuredClone` fallback for legacy non-string `chart.kind` arrays) is used instead of cloning the entire settled array with `structuredClone`, because benchmarking on 100 KiB showed `structuredClone(settledBlocks)` took ~5.5 ms/chunk (~2.5x slower than full re-parse at ~2.2 ms), whereas typed deep cloning takes ~0.31 ms/chunk while providing identical mutation isolation.
- **Settling boundaries:** `parseAnswerLines` settles at complete blank lines, closed code/special fences, dividers, and non-pipe headings (headings containing `|` are intentionally not settled early because a subsequent `| --- |` separator converts them into a table header).

### Unverified cases (requires macOS / other environments)

- **Swift not compiled locally:** Swift toolchain and Xcode are not installed on this Linux host, so `swift test` was NOT run here. `Sources/AnswerMarkdown/AnswerMarkdownParser.swift` (whole-line-bold heading regex fix `^\*\*([^*]+)\*\*(:?)$`) and `Tests/AnswerMarkdownTests/ParserTests.swift` (exact 122 fixture count check `>= 117`, streaming + settled reference policy tests, multi-bold paragraph test, and invalid chart / incomplete fence tests including `["pie"]` array coercion) were checked manually against Swift 6 syntax and existing `AnswerBlock` / `AnswerMarkdownParser` APIs, and must be verified on macOS (`swift test` / GitHub Actions `macos-15`).
- **Node 22 runtime, remote CI, and real-device rendering:** Verified locally on Node 24 (`v24.23.0`) on Linux x64; Node 22 execution, GitHub Actions runner execution, and on-device web/iOS rendering remain unverified locally.

## Next change

1. Run `swift test` on macOS (or verify the `swift` job in `.github/workflows/test.yml`) to confirm Swift parity across all 122 `cases.json` fixtures and new Swift unit tests.
2. Optionally wire `scripts/generate-corpus.mjs` JSON output into a Swift differential test harness on macOS.

See [the roadmap](ROADMAP.md) and [verification steps](TESTING.md). Record the commit, operating system, exact command, and any unverified case when handing work to the next maintainer. Pass only public, reproducible examples between projects.

## Related library

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Use a decoder to assemble text before parsing it.

### Swift integration

Swift callers can use `parseAnswerMarkdown(_:options:acceptReference:)` in both settled and streaming modes to enforce local reference rules. Keep the default parser and `answerBlocksJSON` fixture output stable.
