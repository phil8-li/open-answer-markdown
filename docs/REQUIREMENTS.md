# Requirements

What the package must do for the people who use it, and where that is proved. The scene: a report starts with a heading and arrives in pieces. Its table and its chart must be the same at the end, on the web and on a phone.

| Requirement | Proof |
| --- | --- |
| The pieces of the text do not change the result | `test-document.mjs`, `test-engine.mjs`, `DocumentTests.swift` |
| An edit of an earlier line leaves no old block | `test.mjs`, `test-document.mjs` |
| TypeScript and Swift give the same blocks and nodes | [Shared cases](TESTING.md#which-file-tests-what) and [two generated corpora](TESTING.md#compare-typescript-and-swift) |
| Update cost follows the new text, not the length of the answer | [Budgets](TESTING.md#budgets), [Performance](PERFORMANCE.md) |
| Blocks do not vanish while text arrives, and people can see what is final | `test-document.mjs` |
| Unknown or broken syntax stays readable | [What bad input gives](LIMITS.md#what-bad-input-gives), `test-content.mjs` |
| Lost, repeated and broken messages are found | `test-change.mjs`, `ChangeTests.swift` |
| Programs for 0.1.0 still work, and an app can go back | `npm run test:integration` |
| The package works alone, from its archive, without other packages | `npm run test:integration` |
| Links, documents and tools stay under the control of the app | [What your app must do](LIMITS.md#what-your-app-must-do) |
