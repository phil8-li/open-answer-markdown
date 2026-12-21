# Open Answer Markdown handoff

Both the TypeScript parser (`options.acceptReference`) and the Swift parser (`parseAnswerMarkdown(_:options:acceptReference:)`) accept an optional reference predicate for `context` fences in streaming and settled modes while preserving the default policy when omitted. Supply the same predicate for incremental and settled parsing.

## Start here

Read [requirements](REQUIREMENTS.md), [architecture](ARCHITECTURE.md), [roadmap](ROADMAP.md), and [verification steps](TESTING.md). Exercise `parseAnswerMarkdown(text, { streaming, acceptReference })`, `createAnswerMarkdownStream(options)`, `parseAnswerChart(source)`, and `validateAnswerBlocks(blocks)` before changing the implementation.

A report starts with a heading and arrives in pieces. Its table and chart must have the same final blocks on the web and on a phone.

## Latest verified state

Implementation `34b2a0f4c4a21618782d268d0ad6af679714a2d2`, compared with `1649b96`. Linux x64, Node 24.23.0, npm 11.21.3. No new runtime dependencies, fixture edits, or wire-format changes.

- `npm run build && npm run typecheck && npm test`: **141/141** Node tests (previously 132), including same-stream recursive callback rejection and recovery. `git diff --exit-code dist/` is clean after rebuilding. `node example.mjs` passed.
- All 122 shared fixtures pass on Node, including patch replay at every code-point prefix (12,925 comparisons). The 250-case generated corpus passes; an additional local comparison checked 5,606 prefixes against the former build across streaming and settled modes. Stress tests cover >1 MiB / 10,000 blocks, long delimiter runs, and 1,000 sequential streams.
- `npm pack --dry-run`: 14 files. Installed the archive in an empty temporary project offline with scripts disabled. Exercised all seven runtime exports and the `schema/v1` subpath. A fresh TypeScript consumer passed `tsc --noEmit --strict --module NodeNext --moduleResolution NodeNext --skipLibCheck false --resolveJsonModule`, including a read-only snapshot assertion.
- `node bench.mjs` works standalone. `node --expose-gc bench.mjs <previous-dist-index>` compared the old callable to the mutable callable, immutable `push`, `diff` and delta `append` using the [benchmark procedure](TESTING.md). See [measured medians](../README.md#benchmarks--differential-corpus). At 500 KiB, `append` had a 0.143 ms p99 chunk versus 6.813 ms before. In a separate 500,400 UTF-16 unit retention probe, the old callable kept 96.774 MiB live versus 2.017 MiB for `push` (V8, after forced GC). Dropping three batches of 1,000 sessions changed the live heap by 43,904, 28,800 and 11,280 bytes. These samples are not peak allocation measurements or memory guarantees.

### Implementation notes

- `stream(text)` remains mutable. `push(text)` shares deeply frozen blocks. `diff`/`patch` and `append`/`pushDelta` expose lazy snapshots and changed positions. Only actual deltas skip exact settled-prefix comparison. The active suffix may itself be large. See [architecture](ARCHITECTURE.md) for ownership and retention constraints.
- Source ranges and pure, synchronous host fence handlers are TypeScript options. Ranges are intentionally local/non-enumerable. Custom handlers cannot override `tools`, `context`, `chart`, `options` or `insights`; render returned blocks as untrusted v1 data. No tools are executed.
- Complete blank lines, closed fences, dividers and non-pipe headings may settle. A pipe-containing heading may turn into a table header. Both parsers scan inline delimiters directly, tracking failed link endpoints. Swift's compiled block patterns were already static; it now skips unrelated regexes, uses a plain-text fast path and splits table cells using UTF-8 delimiters.

### Not verified locally

No Swift toolchain or Xcode was installed. Run `swift test` on Swift 6 / macOS CI to verify compilation, the 122 shared fixtures and the new stress test. Node 22, remote CI, device UI rendering and native performance were not measured.

## Next change

1. Run `swift test` on macOS (or verify the `swift` job in `.github/workflows/test.yml`) to confirm Swift parity across all 122 `cases.json` fixtures and new Swift unit tests.
2. Optionally wire `scripts/generate-corpus.mjs` JSON output into a Swift differential test harness on macOS.

See [the roadmap](ROADMAP.md) and [verification steps](TESTING.md). Record the commit, operating system, exact command, and any unverified case when handing work to the next maintainer. Pass only public, reproducible examples between projects.

## Related library

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Use a decoder to assemble text before parsing it.

### Swift integration

Swift callers can use `parseAnswerMarkdown(_:options:acceptReference:)` in both settled and streaming modes to enforce local reference rules. Keep the default parser and `answerBlocksJSON` fixture output stable.
