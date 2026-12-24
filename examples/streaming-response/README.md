# Streaming Response

Reference application joining [`@phil8-li/open-resumable-chat-stream`](https://github.com/phil8-li/open-resumable-chat-stream) and [`@phil8-li/open-answer-markdown`](https://github.com/phil8-li/open-answer-markdown) (TypeScript and Swift) through public interfaces only.

It proves one end-to-end guarantee: **the final rendered blocks equal a full `parseAnswerDocument` of the producer's final text in TypeScript and in Swift, for both browser-side and server-side parsing, regardless of connection drops, byte cuts, multi-part splits, duplicate tails, replay-window eviction, server restarts, rewrites during outages, page crashes, or cancellation.**

## Data flow

```text
Seeded Producer (src/producer.mjs)
  ├── multi-script Unicode (Chinese, Arabic, emoji surrogate pairs, combining marks)
  ├── 500-row tables, nested task/ordered lists, math, code, diff, tools, context, chart, insights, options, embed
  └── random piece sizes with forced splits inside surrogate pairs, combining marks, code fences, and mid-stream rewrites
        │
        ▼
Streaming Server (src/link.mjs)
  ├── Browser-parse mode: appends raw { kind: "delta" | "rewrite" | "finish" } to createReplayBuffer
  └── Server-parse mode:  runs createAnswerDocument on the server and appends AnswerChange ops to createReplayBuffer
        │
        ▼  createFairSender over in-memory faulty link (cuts, duplicates, delays, reorder, eviction, epoch restart)
        │
Resumable Client (src/link.mjs)
  ├── Live path:    readResumableFrames + longRunning() + onResync snapshot recovery
  └── Durable path: consumeDurable + atomic CheckpointStore (survives page crash and reload)
        │
        ▼  AnswerSnapshot (nodes keyed by node.key, shared unchanged block/row/item references)
        │
Keyed DOM Renderer (src/renderer.mjs)           Native Swift Parity (Package.swift)
  ├── BLOCK_RENDERERS map + unknown fallback      ├── AnswerDocument.append / sync / finish
  ├── patches table rows & list items in place    └── AnswerSnapshot.apply(AnswerChange(json:))
  └── preserves DOM identity, selection & scroll
```

## Who owns which state

| State | Browser-parse mode | Server-parse mode |
| --- | --- | --- |
| Source Markdown text | Producer / server (for snapshots) and client checkpoint store | Producer / server only (browser never receives raw Markdown) |
| `AnswerDocument` parser | Browser (`createAnswerDocument`) | Server (`createAnswerDocument`); browser only calls `applyAnswerChange` |
| Replay log & run `epoch` | Server (`createReplayBuffer` + `createFairSender`) | Server (`createReplayBuffer` + `createFairSender`) |
| Stream `Cursor` & durable checkpoint | Client (`consumeDurable` + `CheckpointStore`, atomic write of state + cursor) | Client (`consumeDurable` + `CheckpointStore`, atomic write of `AnswerSnapshot` + cursor) |
| DOM elements, selection, scroll | Keyed renderer (`src/renderer.mjs`) keyed by `node.key` | Keyed renderer (`src/renderer.mjs`) keyed by `node.key` |

## What the host still has to provide

The two libraries intentionally do not supply:

1. **Transport & HTTP/WebSocket framing** — this example uses an in-memory `createFairSender` link; a production host serves `createFairSender` over HTTP NDJSON (`flushHeaders()`), SSE, or WebSocket.
2. **Authorization** — `resolve(stream)` on `createFairSender` and `acceptReference(id)` on `createAnswerDocument` are host policy checks.
3. **Durable storage** — `CheckpointStore` on the client (e.g., IndexedDB or atomic file) and persisted text/snapshots on the server so restarts with a new `epoch` can answer `onResync`.
4. **URL & tool safety** — blocks are untrusted data; `src/renderer.mjs` permits only `http:` / `https:` links, never uses `innerHTML`, and never executes `tools` or `options`.
5. **Replay window sizing (`maxFrames`)** — `open-resumable-chat-stream` allows one `onResync` per connection drop unless a new event arrives or the connection lasts 500 ms. In production, size `createReplayBuffer({ maxFrames })` above the maximum number of frames a producer can append during one snapshot round-trip so the snapshot cursor is not evicted before the client reconnects. In this in-memory harness, the `expiredWindow` and `serverRestart` fault drivers pause the remaining tail until the post-resync connection opens so snapshot-plus-tail recovery is always exercised deterministically.

## Faults exercised

| Fault | What it does | Expected recovery |
| --- | --- | --- |
| Cut inside a character | Splits UTF-8 multi-byte sequences on the wire AND UTF-16 surrogate pairs / combining marks in producer deltas | `ChatNdjsonDecoder` reassembles UTF-8 bytes; `createAnswerDocument` holds lone high surrogates until the low surrogate arrives |
| Cut inside a part | Sets `maxFrameBytes: 1024` so large values split into multi-part wire frames (`"part": 1..N`), then drops the link after part 1 | `readResumableFrames` reconnects and delivers the complete value once with no partial corruption |
| 100 reconnects | Drops the link 100 times across one stream | `longRunning()` reconnects after every drop without losing or duplicating a single event |
| Duplicate tail after reconnect | Re-sends up to 3 already-delivered frames on every reconnect | Sequence tracking suppresses every duplicate (`duplicatesSuppressed > 0`, 0 duplicate deliveries) |
| Expired replay window | Small `maxFrames` log evicts unread frames during an outage while holding the remaining tail for post-resync streaming | Sender sends `expired` (`reason: "evicted"`); `onResync` loads server snapshot + cursor and streams the remaining tail |
| Producer restart (new epoch) | Server creates a fresh `createReplayBuffer` with a new `epoch` (`run-2`) and drops active senders | Client receives `ReplayWindowExpiredError` (`reason: "epoch"`), resyncs from snapshot, and streams the tail on the new epoch |
| Rewrite during an outage + link delay | While disconnected, producer calls `sync` to rewrite an earlier settled section and delivers pages with randomized `delayMs` jitter | Client receives the `splice` / `rewrite` upon reconnect and converges to `parseAnswerDocument(finalText)` |
| Reordered frames | Late earlier frame is suppressed as duplicate; forward-swapped frame raises `SEQUENCE_GAP` | No event is silently skipped or applied out of order |
| Page crash & reload | Aborts `consumeDurable` mid-stream (alone, with expired window, and with server restart), reloads from `CheckpointStore` | Reload resumes from the stored state + cursor and ends identically |
| Cancel | Client sends `{ type: "cancel", stream }`, invoking server `onCancel` | Log ends with `"cancelled"`, `finish()` flushes held text, final blocks match partial `serverText` |

## Commands

Run from `examples/streaming-response` (Node 22+; Swift 6 is optional for `npm test` — when `swift` is absent from `PATH`, the Swift parity check is skipped, and `SWIFT_TEST_COMMAND=none npm test` leaves it out):

```sh
npm ci                                      # install dependencies first
npm test                                    # scenarios, all faults, 4 invariants (+ Swift parity if swift is installed)
npm run stress -- --rounds 10000 --seed 1   # 10,000 seeded runs up to 100,000 chars
npm start                                   # local page on http://127.0.0.1:4172
npm run bench                               # parse/Node fake-DOM renderer latency (10k, 100k, 1M) and wire bytes
swift test                                  # Swift 6 parity against recorded fixture.json
```

All content is invented and neutral; time, randomness, and faults are deterministic from `--seed`. No server, account, API key, or network is used at run time.
