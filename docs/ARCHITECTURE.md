# Architecture

## Source of truth

Start in `src/answer-markdown.ts`, `src/answer-chart.ts`, `src/schema.ts`, `schema/answer-blocks.v1.json`, and `Sources/AnswerMarkdown/`.

Both TypeScript (`options.acceptReference`) and Swift (`parseAnswerMarkdown(_:options:acceptReference:)`) accept an optional reference predicate for `context` fences in streaming and settled modes while preserving the default policy when omitted. Supply the same predicate for incremental and settled parsing.

## Consumer boundary

Keep document lookup, link authorization, URL-scheme validation (`href` and `action.href`), and custom report types in the host. Never execute `tools` or `options` descriptions.

## Composition

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Use a decoder to assemble text before parsing it.

Treat the exported TypeScript/Swift contracts and versioned block schema (`ANSWER_BLOCK_SCHEMA_VERSION = 1`, `schema/answer-blocks.v1.json`) as the integration boundary. Keep optional adapters separate from the core. A breaking change needs a new schema version, a migration example, and a way to read existing data.
