# Contributing to Open Answer Markdown

## Report a bug

[Open an issue](https://github.com/phil8-li/open-answer-markdown/issues) with the shortest synthetic text that shows it, the pieces that you sent, the blocks that you expected and got, and your versions of Node or Swift. Leave out private answers, names and keys.

## Build and test

You need Git, Node.js 22 or newer and npm. Use your own fork in the first line if you want to send a change.

```sh
git clone https://github.com/phil8-li/open-answer-markdown.git
cd open-answer-markdown
npm ci
npm run typecheck && npm test
npm run test:integration
node example.mjs && node example-document.mjs
```

With Swift 6, also run `swift test`. If you do not have Swift, say in the pull request that you skipped it. [All commands](docs/TESTING.md)

## Change the parser

1. Add a test that fails. An example that both languages must read goes into a [shared case file](docs/TESTING.md#which-file-tests-what).
2. Change TypeScript **and** Swift. If you can write only one, say so in the pull request.
3. Keep the [invariants](docs/ARCHITECTURE.md#invariants) and what [must not change](AGENTS.md#what-must-not-change).
4. Run `npm run build` and commit `dist/` with the source.
5. Describe a visible change in [CHANGELOG.md](CHANGELOG.md), and update the page about the subject.

## Change the documentation

Each subject has one page; the [README](README.md#documentation) names them. `test-docs.mjs` runs each `js` block and compares its output with the `text` block below it. It also checks links, commands, public names and error codes. Give a source for each number.

## Change the project page

Facts and the comparison are in [entity.json](site/entity.json), the templates in [aeo-gen.mjs](site/aeo-gen.mjs). Only the home page is written by hand, outside of its marked JSON-LD part and the commit in its install lines. Design rules are in [DESIGN.md](DESIGN.md). Set `updatedDate` to the day of the change. Then run, with Node.js 24:

```sh
node site/aeo-gen.mjs
node site/aeo-gen.mjs --check
node site/aeo-audit.mjs
node site/check.mjs
STAGE="$(mktemp -d)"
node site/stage.mjs "$STAGE"
```

To look at it, run `node site/serve.mjs --root "$STAGE" --subpath /open-answer-markdown/`. While it runs, `node site/aeo-audit.mjs --base-url http://127.0.0.1:4321/open-answer-markdown/` in another terminal compares what the server sends. Check a narrow screen, the keyboard, reduced motion, and the page without JavaScript.

The browser test needs your own Playwright: `PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs node site/browser-test.mjs "$STAGE"`.

## Send a pull request

Make a branch with one subject and open a pull request against `main`. Say what a person notices, and list the commands that you ran with their results. For a change of speed, give the numbers before and after, the input and the machine. Add pictures for a change of the page.
