# Contributing to Open Answer Markdown

Start with the [handoff](docs/HANDOFF.md) and [architecture](docs/ARCHITECTURE.md). For a bug, [open an issue](https://github.com/phil8-li/open-answer-markdown/issues) with a short synthetic input, chunk boundaries, expected blocks, actual blocks and toolchain versions. Leave out private replies, identifiers and credentials.

## Build and test

Fork the repository for a pull request. Substitute your fork in the clone command if you plan to push a branch. Use Git, Node.js 22 or newer (24 in CI) and npm.

```sh
git clone https://github.com/phil8-li/open-answer-markdown.git
cd open-answer-markdown && npm ci
npm run typecheck && npm test
node example.mjs
npm pack --dry-run
```

`npm test` runs `npm run build` before the Node tests. The example should print a heading and a list. Run `swift test` from the same root with Swift 6 for the native implementation. If a toolchain is missing, say which checks you skipped. Follow the [test guide](docs/TESTING.md) for benchmarks and a clean install from the packed archive.

## Change the parser

- Add a regression test. Put cross-language examples in [cases.json](Tests/AnswerMarkdownTests/cases.json) and update both suites’ count checks when adding fixtures.
- Keep the public API and [v1 schema](schema/answer-blocks.v1.json) compatible. For a breaking change, propose a new schema version and a migration path first.
- Keep link checks, access decisions and document lookup in the host. Never execute tool or option descriptions. Preserve MIT and third-party notices.
- Rebuild tracked `dist/` files from source. Review the diff and include related tests, documentation and [handoff notes](docs/HANDOFF.md).

## Change the website

Edit the home page outside its generated JSON-LD markers. Update [entity.json](site/entity.json) for project facts, comparison copy and the actual date of the content change. Edit [the generator](site/aeo-gen.mjs) for templates, then regenerate and commit the resulting pages together. Run from the repository root with Node 24 after building the parser:

```sh
node site/aeo-gen.mjs
node site/aeo-gen.mjs --check
node site/aeo-audit.mjs
node site/check.mjs --only static
node site/stage.mjs /tmp/stage-open-answer-markdown
node site/serve.mjs --root /tmp/stage-open-answer-markdown --subpath /open-answer-markdown/
```

Use an empty staging directory. For the optional browser suite, set `PLAYWRIGHT_MODULE` to an installed Playwright ES module and run `node site/browser-test.mjs /tmp/stage-open-answer-markdown` with Chrome installed. No browser dependencies ship in the package.

In another terminal run `node site/aeo-audit.mjs --base-url http://127.0.0.1:4321/open-answer-markdown/`. Check the demo and comparison on a phone-width screen and with keyboard navigation, reduced motion and JavaScript disabled. Keep website assets out of the npm package.

## Send a pull request

Create a topic branch, keep the change focused and open a pull request against `main`. Describe the user-visible difference, link the issue, list exact commands and results, and include before/after screenshots for UI changes. For performance changes, record the baseline and measurement conditions rather than promising a speedup on other devices.
