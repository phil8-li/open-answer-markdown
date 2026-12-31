# Testing

## Commands

Run them from the root of the repository. TypeScript needs Node.js 22 or newer, Swift needs Swift 6.

| Command | What it proves |
| --- | --- |
| `npm run typecheck` | Types |
| `npm test` | Builds, then runs all `test*.mjs` files |
| `npm run test:smoke` | Types, build and the 167 tests that 0.1.0 had |
| `npm run test:regression` | The same as `npm test`. Builds and runs all test files. |
| `npm run test:integration` | Packs the archive, installs it offline in empty folders, compiles and runs two strict TypeScript programs (0.1.0 and 0.2.0 including v2 changes, writer and reuse), runs the verbatim `README.md` quick start and checks its output, checks sizes and `dist/`, and exchanges answers, patches and snapshots with the 0.1.0 build |
| `npm run test:front-door` | Installs the package from the `README.md` install address into an empty folder, runs the verbatim `README.md` quick start, and checks every README promise and shared syntax/cut/write case against it (`--source` checks packed HEAD; `--from-git` checks the pinned commit offline from git history; `--allow-pending` reports `PENDING PIN` on non-`main` branches while still requiring the quick start to pass). Checks behavioral promises rather than byte-for-byte `dist/` identity. |
| `npm run test:compatibility` | The integration check, then `swift test` with both generated corpora. Without a working `swift test` it prints `skipped` and the reason. |
| `npm run test:performance` | The three [benchmarks](PERFORMANCE.md) |
| `npm run test:stress` | 100,000 generated answers, whole and in pieces |
| `npm run test:soak` | 100 streams and 100 documents for ten real minutes, with a check against a full parse every 1,000 updates. For another time: `npm run test:soak -- --minutes 1` |
| `swift test` | The Swift tests. Two of them need a corpus file, see below. |

Two variables compare with an older build, and `npm test` can have both:

- `ANSWER_MARKDOWN_BEFORE`: the `dist/index.js` of 0.1.0. One more test runs against it. Without it, that test reports `skipped`.
- `ADDRESS_FUZZ=1 node --test test-syntax-extended.mjs` checks 100,000 seeded addresses instead of 100. Each case checks the writer, visible destinations, every split near the checkpoint and five random chunkings. After every append it compares the document and both stream modes (extended Markdown on and off) with full streaming reads of the same prefix.
- `ANSWER_MARKDOWN_BASELINE`: a checkout with documents (0.2.0 or later), or its `dist/index.js`. `test-limits-linear.mjs` then fails when ordinary text takes more than 10% longer than with that build. Use a quiet machine.

## Compare TypeScript and Swift

TypeScript writes what it reads from generated answers, and the changes that it sends for the documents. Swift must read the same, and get the same snapshots from the changes:

```sh
npm run build
CORPUS="$(mktemp -d)"
node scripts/generate-corpus.mjs --parity --each 3000 --out "$CORPUS/blocks.json"
node scripts/generate-document-corpus.mjs --count 10000 --out "$CORPUS/documents.json"
ANSWER_MARKDOWN_CORPUS="$CORPUS/blocks.json" ANSWER_DOCUMENT_CORPUS="$CORPUS/documents.json" swift test
```

`--seed` makes other answers. `ANSWER_DOCUMENT_ROUNDS` sets the number of random documents in the Swift tests, 150 by default. `ANSWER_ADDRESS_ROUNDS` sets the number of Swift address streaming cases, 100 by default. `ANSWER_ROUND_TRIPS` sets the number of random documents that are written and read again: 10,000 by default in Node, 2,000 in Swift.

For randomized cross-language fuzzing (whole documents, random surrogate-safe cuts, `sync` edits, bidirectional v1/v2 change replay, writer and reuse), run `node scripts/parity-fuzz.mjs --seed <seed> --count <n> --cuts <k>`. Every unique divergence (grouped by fault signature across modes and mismatch kinds) is captured into `Tests/AnswerMarkdownTests/parity-samples.json` — shrinking up to `--max-shrink` (default 25) distinct signatures while preserving any remaining distinct divergences unshrunk, and printing the true total raw divergences, unique signatures, shrunk, unshrunk, and omitted counts (`0` by default). Both `test-parity-samples.mjs` and `ParitySamplesTests.swift` run `Tests/AnswerMarkdownTests/parity-samples.json` permanently. When `.github/workflows/nightly-parity.yml` fails on GitHub Actions, download the `parity-samples` workflow artifact, commit the updated `Tests/AnswerMarkdownTests/parity-samples.json`, fix the engine divergence, and lock each sample's `expected` output.

## Which file tests what

| File | Subject |
| --- | --- |
| `test.mjs` | The API of 0.1.0. Do not change its expectations. |
| `test-engine.mjs` | The engine: fences, cost, callbacks, edits, every short string |
| `test-document.mjs` | Documents: any pieces, edits, keys, held text, errors, callbacks |
| `test-open-tail.mjs` | Open table rows, list items, headings, unclosed markers and links, rewind boundaries, adversarial splits |
| `test-limits-linear.mjs` | Worst-case adversarial inputs: linear read and copy scaling from 4 KB to 64 KB, also for the syntax that only documents have, rewind correctness, plain-text overhead |
| `test-syntax-extended.mjs` | The syntax that documents add: where each rule acts, where it must not, and what shows while text arrives |
| `test-change.mjs` | The receiver: each op, lost, repeated and broken changes, replay |
| `test-change-v2.mjs` | Changes of version 2: each op with a place, bytes for a long row and item, the same snapshots as version 1 |
| `test-content.mjs` | The content readers |
| `test-codec-reuse.mjs` | Blocks to Markdown and back, and old blocks in the place of equal new ones |
| `test-corpus.mjs` | Generated answers, and the scripts that make them |
| `test-front-door.mjs` | The front-door installer and README parity check, offline with positive and negative controls |
| `test-parity-samples.mjs` | Shared cross-language parity regression samples and fuzzer invariants |
| `test-package.mjs` | A sender and a receiver together, by the public names |
| `test-docs.mjs` | The samples, names, codes, links and commands of the documentation |
| `Tests/AnswerMarkdownTests/*Tests.swift` | The same subjects in Swift |

| Shared cases | Number | What |
| --- | ---: | --- |
| `cases.json` | 139 | Text to blocks |
| `markdown-cases.json` | 30 | Extended links and tables, including streaming prefixes |
| `syntax-extended-cases.json` | 197 | More syntax in documents, with cases where a rule must act and cases where it must not |
| `fence-cases.json` | 11 | The two fence rules |
| `document-cases.json` | 27 | Text and edits to nodes |
| `cut-cases.json` | 25 | Links, styles and formulas behind 600 characters of text, for pieces of any size |
| `change-cases.json` | 87 | Changes that apply, and changes that must fail |
| `change-v2-cases.json` | 69 | The same for changes of version 2 |
| `content-cases.json` | 146 | Blocks to content |
| `roundtrip-cases.json` | 28 | Text to blocks, to text, to the same blocks |
| `write-cases.json` | 60 | Text to blocks, and the exact text that both languages write |
| `reuse-cases.json` | 13 | Two texts, and which nodes and keys of the first stay |
| `parity-samples.json` | 0 | Captured minimal TypeScript vs Swift parity regressions |

## Budgets

These limits fail a test when a change passes them. Raise one only for a reason that you write down.

| Budget | Limit | Where |
| --- | --- | --- |
| Archive | 60,000 bytes. The README is in it. | `scripts/check-consumer.mjs` |
| All JavaScript with gzip | 46,000 bytes. `npm run build` leaves comments out of the JavaScript and keeps them in the type declarations. | the same |
| Runtime dependencies | 0 | the same |
| Characters read for ordinary answers, with and without callbacks | fewer than 3 for each character of the text | `test-engine.mjs` |
| Blocks while text arrives, in the shared cases and 400 generated answers | At most one change of type for a block, no block vanishes | `test-document.mjs` |
| 50,000 brackets, a diff of 1 MB | 50 ms | `test-content.mjs` |
| Changes of version 2 for a row or an item of 16,384 characters, one character at a time | 4,000,000 bytes, and at most 2.2 times as many for twice the text | `test-change-v2.mjs`, `ChangeV2Tests.swift` |
| 50,000 blocks in the opposite order, reused | 5 s, to find quadratic work only | `test-codec-reuse.mjs` |
| Project page | 700 KiB | `site/check.mjs` |

Times are not tested otherwise, because shared machines are too noisy.

## Distribution check

`npm run test:integration` is the check of the archive. To try the archive yourself:

```sh
PACK="$(mktemp -d)"; APP="$(mktemp -d)"
npm pack --pack-destination "$PACK"
npm install --prefix "$APP" "$PACK"/*.tgz
(cd "$APP" && node --input-type=module -e 'import { parseAnswerDocument } from "@phil8-li/open-answer-markdown"; console.log(parseAnswerDocument("# OK").nodes)')
```

The archive has `dist/`, the three files of `schema/`, the README, the license and `package.json`.
