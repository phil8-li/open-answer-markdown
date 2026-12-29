# Working on Open Answer Markdown

**Purpose.** Read an answer while it arrives, and give an app typed blocks with stable keys and small changes, the same in TypeScript and in Swift.

**If you only use the package,** read [README.md](README.md), copy from [docs/EXAMPLES.md](docs/EXAMPLES.md), and look up names in [docs/API.md](docs/API.md). The samples run in the tests.

**If you change the package,** read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and go on here.

## Correct integration, in six rules

1. Use one `createAnswerDocument()` for each answer. Give `append` only new text.
2. Always call `finish()`, also after an error or a stop. Else the end stays hidden.
3. Use `node.key` as list key, and skip a block when `node.block` is the same object.
4. The first message of each connection is a snapshot, then changes. On any `AnswerDocumentError` of the receiver, ask for a snapshot.
5. Store the source text, not the snapshot.
6. Blocks are untrusted data. Check URL schemes, authorize references, never run `tools`.

## Map

| Path | Content |
| --- | --- |
| `src/` | TypeScript. [What each file does](docs/ARCHITECTURE.md#modules) |
| `Sources/AnswerMarkdown/` | Swift, the same behavior |
| `dist/` | Built by `npm run build` and committed. Never edit it. |
| `schema/` | JSON Schemas for blocks and for changes |
| `test*.mjs`, `Tests/` | [Which file tests what](docs/TESTING.md#which-file-tests-what). The JSON files are shared by both languages. |
| `scripts/` | Suites, archive check, corpora, benchmarks, soak test |
| `example.mjs`, `example-document.mjs` | The two shortest programs |
| `site/` | The project page. `entity.json` has the facts, `aeo-gen.mjs` writes `index.md`, `setup.md`, `llms.txt`, `compare/`, `robots.txt` and `sitemap.xml`. Do not edit those. |
| `docs/` | One subject for each page. The table in the README names them. |

## Commands

```sh
npm ci
npm run typecheck
npm test
npm run test:integration
node site/aeo-gen.mjs --check && node site/aeo-audit.mjs && node site/check.mjs
```

Run these before you say that a change is done, and `swift test` with Swift 6. If Swift cannot run, report it as skipped. [All commands](docs/TESTING.md#commands)

## What must not change

- The [11 invariants](docs/ARCHITECTURE.md#invariants).
- Names, options, results and errors of 0.1.0. `test.mjs` proves them: do not change its expectations. Block schema v1 is closed: no new field and no new type.
- The JSON of changes with `v: 1` and with `v: 2`. Receivers reject unknown fields, so an addition needs a new version.
- No runtime dependency, no global state, no network, no log, and no text of the answer in an error.
- The parser does not check links, load documents or run tools. That is the job of the app.
- `answer-engine.ts` and `answer-shape.ts` stay internal.
- MIT and third-party notices. Synthetic test data only.

## Budgets

[Size, work and memory](docs/TESTING.md#budgets). An update reads only the new text, with the [known exceptions](docs/LIMITS.md#costs-that-still-grow).

## Add a feature

1. Find two real uses. If there is one, write an example instead.
2. Choose the smallest place: a reader over blocks, then a fact on a node, then the grammar. The grammar is the last choice, because both engines and all clients must agree.
3. Add shared cases, and see them fail in both languages.
4. Write TypeScript and Swift. Compare each update with a read of the whole text, for random pieces with a fixed seed.
5. If the output of `parseAnswerMarkdown` would change, make it an option that is off, or a new schema version.
6. Describe the name in `docs/API.md` or the syntax in `docs/SYNTAX.md`, and the change in `CHANGELOG.md`.
7. Run `npm run build`, and commit `dist/`, tests and pages with the source.

## Release

[Steps](docs/HANDOFF.md#release). The install address in the README names a commit and is set last, by `node site/set-install-pin.mjs <commit id>`.

## Known traps

- The revision counts the updates of one document object. After a restart it starts at 1 again.
- `sync` opens a finished document again. `append` after `finish` throws.
- A table waits for its separator line, so a test with half a table sees no node.
- A new test or shared case changes `facts.tests` in `site/entity.json`, and the number on the home page.
- The README is in the archive, and the archive has a limit.
- `package-lock.json` must name the public npm registry. Check it after each `npm install`.
- [Code that is easy to break](docs/HANDOFF.md#things-that-are-easy-to-break)
