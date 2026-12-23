# Verification

Run from the repository root with Node.js 22 or newer (CI runs on Node 24). Swift tests require Swift 6 (run on macOS or a Linux Swift 6 toolchain). See [setup instructions](../README.md) for additional prerequisites.

```sh
npm ci
npm run typecheck
npm test
node example.mjs
npm run bench
swift test
```

You can also export the deterministic differential corpus to JSON for cross-language inspection:

```sh
npm run build
CORPUS="$(mktemp)"
node scripts/generate-corpus.mjs --count 1000 --out "$CORPUS"
ANSWER_MARKDOWN_CORPUS="$CORPUS" swift test
```

## Acceptance scenario

A report starts with a heading and arrives in pieces. Its table and chart must have the same final blocks on the web and on a phone.

Compare every code-point and grapheme prefix of a mixed Unicode fixture with a full streaming parse (default and custom `acceptReference`). Replace an earlier line and assert the cached prefix is invalidated with zero stale blocks.

## Streaming regression and benchmark checks

`npm test` includes 139 shared cases, a 1,000-case deterministic corpus, patch replay at every code point of all fixtures, streaming UTF-8 decoding byte by byte on short fixtures and at randomized cuts on 100 KiB and 1 MiB active blocks, CRLF and split-surrogate offsets, late reads of old snapshots, malformed custom handlers, 50,000 repeated delimiters, a 1 MiB+ / 10,000-block report, and 1,000 sequential streams. The stress test bounds **reparsed characters**, not CPU time; timing thresholds are noisy on shared runners. Swift tests cover the same fixtures plus long delimiters and Unicode tables.

For a reproducible prior-build comparison without a sibling checkout, use the committed ESM build from the release under test:

```sh
npm run build
BASE="$(mktemp -d)"
git archive 1649b96 dist package.json | tar -x -C "$BASE"
node --expose-gc bench.mjs "$BASE/dist/index.js"
```

Run `node bench.mjs` without a path for current-only results. The script checks the final AST for each run. Inputs are constructed once, split into 200 code-point-safe chunks, and reused across 3 warmups and 11 timed runs. `call` copies mutable snapshots, `push` shares frozen blocks, `diff` generates patches from full input, and `append` uses only deltas. Patch timings exclude patch application, rendering and lazy final snapshot access. Single-shot parsing uses the complete 500 KiB input without streaming healing. `--expose-gc` adds a separate live-parser retained-heap sample over 200 growing snapshots and three batches of 1,000 dropped sessions. GC deltas can be negative and are not peak RSS or proof of zero leaks.

### Single active block and scaling

Run `node scripts/bench-active.mjs` or pass a prior build's `dist/index.js` as the first argument. For each ASCII shape, warm up twice and measure five runs of twenty successive 256-byte continuations starting at 100 KiB or 1 MiB. This reports N=100 chunk p50/p95/p99/max, excluding initial ingestion, consumer array materialization, and rendering. `call` includes its mutable output. The separate curve measures full ingestion in 16 KiB deltas over 16–1024 KiB, N=5 total times per size after two warmups (median and maximum only). Both scripts omit p95 below 20 samples and p99 below 100. Every run checks the final AST outside the timer. Inspect `reparsedChars/totalChars` alongside noisy wall times: an uninterrupted whole-tail reparse reaches 32.5× at 1 MiB. The 8 ms p95 target is for `append`, not deep clones or DOM work.

## Distribution check

Run `npm pack --dry-run`, inspect the file list (`dist/` and `schema/`), then install the actual packed archive into a clean `/tmp` directory outside this checkout:

```sh
PACK_DIR="$(mktemp -d)"
TEST_DIR="$(mktemp -d)"
TARBALL="$(npm pack --silent --pack-destination "$PACK_DIR" | tail -n 1)"
(cd "$TEST_DIR" && npm init -y >/dev/null)
npm install --prefix "$TEST_DIR" "$PACK_DIR/$TARBALL"
(cd "$TEST_DIR" && node --input-type=module -e '
  import {
    ANSWER_BLOCK_SCHEMA_VERSION,
    createAnswerMarkdownStream,
    parseAnswerChart,
    parseAnswerMarkdown,
    validateAnswerBlocks,
  } from "@phil8-li/open-answer-markdown"
  console.log({ ANSWER_BLOCK_SCHEMA_VERSION, blocks: parseAnswerMarkdown("# OK") })
')
```

Verify `parseAnswerMarkdown(text, { streaming, acceptReference })`, `createAnswerMarkdownStream`, `parseAnswerChart`, `ANSWER_BLOCK_SCHEMA_VERSION`, and `validateAnswerBlocks` through the public export without parent dependencies. Record skips (such as `swift test` on Linux hosts without Swift) separately from successful checks. Compare a fresh `npm run build` against the tracked `dist/` directory (`test -z "$(git status --porcelain -- dist)"`).
