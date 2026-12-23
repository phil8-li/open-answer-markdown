# Architecture

## Source of truth

Start in `src/answer-markdown.ts`, `src/answer-chart.ts`, `src/schema.ts`, `schema/answer-blocks.v1.json`, and `Sources/AnswerMarkdown/`.

Both TypeScript (`options.acceptReference`) and Swift (`parseAnswerMarkdown(_:options:acceptReference:)`) accept an optional reference predicate for `context` fences in streaming and settled modes while preserving the default policy when omitted. Supply the same predicate for incremental and settled parsing.

## Consumer boundary

Keep document lookup, link authorization, URL-scheme validation (`href` and `action.href`), and custom report types in the host. Never execute `tools` or `options` descriptions.

## Composition

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Use a decoder to assemble text before parsing it.

Treat the exported TypeScript/Swift contracts and versioned block schema (`ANSWER_BLOCK_SCHEMA_VERSION = 1`, `schema/answer-blocks.v1.json`) as the integration boundary. Keep optional adapters separate from the core. A breaking change needs a new schema version, a migration example, and a way to read existing data.

## Incremental parser ownership

The TypeScript callable owns an append-only array of frozen settled blocks, a short array for the active suffix, and the raw prefix, offset and line checkpoint needed for future full snapshots. Settling requires a complete boundary; a heading containing a pipe could still become a table. A prefix mismatch switches to a new array. A lazy snapshot captures the old array and its visible length so later updates do not change the result. Legacy calls copy the tree for caller mutation. Patch consumers can skip snapshot construction entirely.

Full snapshots use a boundary check followed by exact equality, not a probabilistic fingerprint. On V8 the parser detaches the active suffix from large growing strings before taking slices so a small paragraph does not retain a previous full snapshot. True deltas retain the raw active suffix for fallback. At 512 UTF-16 units, the parser attempts a checkpoint inside a single growing block. Lists and tables keep the final row or item live for lookahead and streaming healing. Ordinary code keeps both the visible text and the complete text including trailing LFs. Prose and quotes retain ambiguous openers, trailing whitespace and scalar/escape context, committing only stable spans. The next delta parses that remainder plus new input. Full snapshots start a new checkpoint. Callback policies, structural changes, ambiguous line starts, special fences and long unmatched openers may still require a large reparse.

For rows, items and runs, a frozen block captures a length in an append-only prefix and a frozen suffix. Array getters combine them lazily into a stable frozen array. Comparison within a lineage skips shared positions, including on old snapshots read late. Enumerating or cloning every output array at every chunk still has cumulative quadratic cost; patch-only consumers can avoid that materialization. Storage scales with source and output, not a fixed budget; callers should discard obsolete snapshots and release streams after each answer.

`includeRanges` indexes original raw lines before CRLF normalization. Non-enumerable `range` metadata is compared explicitly for patches but never written to the v1 JSON format. Trusted custom fence handlers return validated, detached v1 data, not arbitrary new block variants. Both these options and incremental update methods are TypeScript-only. Swift shares the default wire format and streaming-tail semantics, not a persistent stream cache.
