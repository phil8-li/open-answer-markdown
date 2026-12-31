# Maintenance handoff

For the next maintainer. Rules for changes are in [AGENTS.md](../AGENTS.md).

## State of 0.2.0

- All Node tests pass on Node 22.24, 24.24 and 26.8, and all 119 Swift tests (plus 9 in `examples/phone-benchmark`) pass on a development machine without the real XCTest. [What was tested where](COMPATIBILITY.md)
- The archive, the 0.1.0 programs and the way back to 0.1.0 are checked by `npm run test:integration`.
- No runtime dependency. The only development dependency is TypeScript 5.9.3.
- The workflow passed for commit `e55dddd`: Node 22, 24 and 26 on Linux, and the real `swift test` on macOS 15 with both corpora.

Not verified: Swift 6.0 itself, phones and simulators, Safari and Firefox, Linux with Swift, and times on a quiet machine.

## Release

There are no tags and no npm releases. A version is a commit on `main`.

1. Set the version in `package.json` and `package-lock.json`, describe it in [CHANGELOG.md](../CHANGELOG.md), and set `updatedDate` in `site/entity.json` to the date of the text.
2. Run `npm ci`, `npm run typecheck`, `npm test`, `npm run test:compatibility`, and the [site checks](../CONTRIBUTING.md#change-the-project-page).
3. `package-lock.json` must name `registry.npmjs.org` only.
4. Merge into `main`. Never squash the merge with the next step.
5. Set the install address, which names the merge commit: `node site/set-install-pin.mjs <commit id>`. Commit that alone. A commit cannot contain its own ID.
6. Wait for both workflows, `Test` and `Deploy landing page`. Then install the address from the README in an empty folder and run the quick start.

## Things that are easy to break

- **Regular expressions with `$` and the `u` flag.** Some versions of V8 judge an emoji at the end wrongly. Anchor at the start, and keep all three Node versions in CI.
- **`trim`, `\s` and `.`** mean different characters in JavaScript and in Swift. Swift has its own functions for them in `AnswerUnits.swift`.
- **Older Swift compilers.** `Package.swift` allows Swift 6.0, and a newer compiler accepts more. Give a value a type when it comes from `??` after a closure, and write `first(where: { })`. Only the workflow proves the older compiler.
- **Swift arrays in an enum.** One hidden reference to the block makes each update copy the whole table. Measure after a change in `AnswerChange.swift`.
- **The two inline scans.** The scan with the wider links keeps each link that the default scan finds, so a checkpoint in a paragraph must know where both of them are. `skip` in the engine and in `InlineReader` says how far the default scan is ahead. A rule that ends a span in one scan only must also block a cut there. `cut-cases.json` and the random test beside it find mistakes only behind about 500 characters.
- **Callbacks.** A read that may be thrown away must not call one. Read rows directly, not by a trial parse.
- **The hold rule** has a reference in `scripts/hold-oracle.mjs`. Change both, and Swift, in one commit.
- **The receiver is strict.** A new field in a change breaks every client that is installed. Versions 1 and 2 are closed, so it needs a new version that a sender turns on. Do not add a case to `AnswerChangeOp` either, in TypeScript or in Swift: programs switch over it without a default.
- **A long README** counts for the size of the archive.
- **Two test counts.** A new top-level test or shared case changes `facts.tests` in `site/entity.json` and the number on the home page. `site/aeo-audit.mjs` says so.

## Decisions to keep

- A second API beside the first, because blocks and patches of v1 are closed shapes. New fields would break programs that check them.
- Citations, callouts, tasks, diffs and embeds are readers over plain blocks. An app that does not know them still shows readable text.
- A list from a fence parser gets the indent of its fence in each mark, not 0, so that a view can place it.
- The parser drops a broken data fence in `parseAnswerMarkdown`, as 0.1.0 documented it. A document shows it.

Open work is in the [roadmap](ROADMAP.md).
