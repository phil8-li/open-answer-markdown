# Compatibility

Version 0.2.0. "Tested" means that the tests ran there on a development machine (macOS 27.2.1, Apple M5 Pro). The [workflow](../.github/workflows/test.yml) runs them on Linux and macOS for each push; its badge in the README shows the last result.

| Environment | State |
| --- | --- |
| Node.js 22.24, 24.24, 26.8 | Tested: a clean clone, the build, all Node tests, the examples and the packed archive |
| Node.js 20 and older | Not supported |
| `import` | The package is an ES module. `require()` works in the three tested versions, because Node loads ES modules that way. |
| TypeScript 5.9.3, `strict`, `NodeNext` | Tested: two programs that use all public functions compile against the archive |
| Bundlers | esbuild 0.28.1 tested. It leaves out the parser when an app imports only the receiver. |
| Chrome 160, Chromium 153 | Tested: the demos of the project page in Chrome, and DOM updates in Chromium |
| Safari, Firefox | Not tested |
| Swift 6.4 on macOS | 119 root tests pass (1 corpus test skipped without `ANSWER_PARITY_CORPUS`) on the development machine with a small replacement for XCTest, because that machine cannot start `swift test`. `examples/phone-benchmark` adds 8 standalone Swift tests. |
| Swift 6.1 on macOS 15 | Tested: the workflow ran the real `swift test` with commit `e55dddd` (59 tests at that commit, with both generated corpora). Newer tests run in CI after push. |
| Swift 6.0 | The lowest version that `Package.swift` allows. Not tested on its own. |
| iOS 16 | Type-checked for Mac Catalyst 16. Not compiled for a device, and not run on a simulator or a device. |
| Swift on Linux | Not tested |
| Phones: speed, memory, energy | Not measured yet (no physical phone connected). Ready-to-run Swift 6 / SwiftUI harness: [`examples/phone-benchmark/`](../examples/phone-benchmark/README.md). |

## TypeScript and Swift

Both read the same text to the same blocks, nodes and keys, and each one applies the changes of the other.

| Comparison | Documents | Different |
| --- | ---: | ---: |
| Blocks of generated answers: valid, broken, cut, random. On Node 22, 24 and 26. | 12,000 | 0 |
| Documents after every piece, after an edit and at the end, on the same versions | 10,000 | 0 |
| Hand-written edge cases | 32 | 1 |

The one difference: JSON in a `chart` can contain half of a surrogate pair, such as `"\ud800"`. A Swift `String` cannot hold it, so Swift gives U+FFFD. In a document both languages give U+FFFD.

One more difference is a limit, and only in the functions of 0.1.0: `parseAnswerMarkdown` and `parseAnswerChart` accept a `chart.kind` in at most 512 arrays in Swift, and in any number in TypeScript. In a document [the limit is the same](LIMITS.md#sizes).

Only in TypeScript: `includeRanges`, `customFences` for `parseAnswerMarkdown`, the stream with v1 patches, and the option fields `description`, `icon`, `accent` and `prompt` that only a fence parser of your own can set.

## Versions of the data

| Data | 0.1.0 reads it | 0.2.0 reads it |
| --- | --- | --- |
| Source text | Yes. Fences can [look different](MIGRATION.md#the-fence-rule). | Yes |
| Blocks, schema v1 | Yes | Yes |
| v1 patches | Yes, from both versions | Yes, from both versions |
| Snapshots and changes, `v: 1` | No. [Convert them first](MIGRATION.md#go-back) | Yes |
| Changes, `v: 2` | No | Only builds that have the option `changeVersion`. Older ones throw `version`. |

A receiver rejects unknown fields and another `v`. A new kind of block, op or field therefore needs a new version number.

`npm run test:integration` checks the version rows: it takes the 0.1.0 build from the Git history, and validates 139 answers, replays 139 patch streams, and converts 139 snapshots between the two versions.
