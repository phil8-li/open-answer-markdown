# Architecture

## Source of truth

Start in src/answer-markdown.ts, src/answer-chart.ts, Sources/AnswerMarkdown.

The TypeScript parser now accepts an optional reference predicate for context fences. Supply the same predicate for incremental and settled parsing. The Swift parser currently uses the default policy.

## Consumer boundary

Keep document lookup, link authorization and custom report types in the host. Never execute tool descriptions.

## Composition

[Open Resumable Chat Stream](https://github.com/phil8-li/open-resumable-chat-stream) — Use a decoder to assemble text before parsing it.

Treat the exported contract as the integration point. Keep optional adapters separate from the core. A breaking change needs a migration example and a way to read existing data.
