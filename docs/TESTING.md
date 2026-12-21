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
node scripts/generate-corpus.mjs --count 250 --out /tmp/corpus.json
```

## Acceptance scenario

A report starts with a heading and arrives in pieces. Its table and chart must have the same final blocks on the web and on a phone.

Compare every code-point and grapheme prefix of a mixed Unicode fixture with a full streaming parse (default and custom `acceptReference`). Replace an earlier line and assert the cached prefix is invalidated with zero stale blocks.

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
