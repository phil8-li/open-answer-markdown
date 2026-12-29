# Performance

All values come from one development machine, not from a server or a phone. The time of an update depends on your input and your device: measure it with the commands below.

## How it was measured

| | |
| --- | --- |
| Before | `c37d9e6`, version 0.1.0 |
| After | `7cec65714cdf086cd42221c66114f28de2128438`, version 0.2.0 |
| Machine | Apple M5 Pro, 15 cores, 48 GB, macOS 27.2.1 |
| Runtimes | Node 24.24.0; Swift 6.4.2 with `-O`; Chromium 153 without a window |
| Method | The two versions ran one after the other, in two rounds with the opposite order. Other work ran on the machine: the load average was 9 to 104. So times are high and differ between rounds. Characters read, sizes of JSON and heap do not depend on the load. |
| Input | One synthetic block that grows, in ASCII: a table, a list, a paragraph, a quote or a code fence. "Mixed" has many small blocks. 1 MB is 1,048,576 characters. |

Two values are round 1 / round 2. `n` is the number of measured updates in each round. The comparison ran with a harness that is not in this repository. To measure the same things yourself:

```sh
npm run test:performance            # runs the first three scripts below
node bench.mjs                      # whole answers with the API of 0.1.0
node scripts/bench-active.mjs       # one block that grows, 16 KB to 1 MB
node scripts/bench-document.mjs     # a document and its receiver, next to v1 patches
node scripts/bench-open-tail.mjs    # standalone open-tail scaling & AB/BA benchmark (4K-16K)
```

To compare with 0.1.0, take its build from the history. The first two scripts accept it:

```sh
BASE="$(mktemp -d)"
git archive c37d9e6 dist package.json | tar -x -C "$BASE"
node --expose-gc bench.mjs "$BASE/dist/index.js"
node scripts/bench-active.mjs "$BASE/dist/index.js"
```

`bench.mjs` prints the time for 200 chunks after 3 warm-up runs, 11 runs, and the heap with `--expose-gc`. `bench-active.mjs` prints the time of 256-character appends (n = 100) and the characters that the parser read. The scripts give p95 only with 20 values or more, and check the result outside the timer. They do not draw anything.

## One update from the parser to the other side

Parse 64 new characters, write JSON, read JSON and apply it. "Before" is the same job with the patches of 0.1.0. n = 100.

| Input | Median before | Median after | JSON before | JSON after |
| --- | ---: | ---: | ---: | ---: |
| Table, 1 MB | 25.7 / 41.8 ms | 0.12 / 0.16 ms | 2,555,227 | 264 |
| List, 1 MB | 29.2 / 45.6 ms | 0.20 / 0.27 ms | 3,682,508 | 399 |
| Paragraph, 1 MB | 18.7 / 33.1 ms | 0.21 / 0.33 ms | 2,934,943 | 272 |
| Code, 1 MB | 1.4 / 2.1 ms | 0.003 / 0.007 ms | 1,102,297 | 145 |
| Table, 100 KB | 2.2 / 4.0 ms | 0.02 / 0.03 ms | 257,371 | 263 |

The p95 for the 1 MB table was 0.22 / 0.31 ms, before 29.9 / 50.4 ms.

All JSON for one answer of 100 KB in pieces of 64 characters, for each character of the text: table 4.1 (before 1,945), list 6.1 (2,803), paragraph 4.3 (2,234), quote 4.9 (2,772), code 2.3 (840). **Many small blocks need more than before:** 7.3 against 6.0.

## The parser alone

| Case, 64 new characters | Before | After | n |
| --- | ---: | ---: | ---: |
| 1 MB table with `acceptReference`, p95 | 38.6 / 59.8 ms | 0.007 / 0.004 ms | 100 |
| 1 MB list after a line of text, p95 | 29.6 / 40.2 ms | 0.004 / 0.006 ms | 100 |
| 1 MB table without options, p95 | 0.010 / 0.007 ms | 0.004 / 0.005 ms | 100 |
| `diff` with the full text, 1 MB table, p95 | 32.4 / 45.8 ms | 0.05 / 0.07 ms | 100 |
| `stream(text)`, 1 MB table, median | 27.9 / 39.2 ms | 4.1 / 6.9 ms | 100 |
| Swift `AnswerDocument`, 1 MB table, p95. Before: a parse of the whole text | 101.8 / 82.8 ms | 0.003 / 0.003 ms | 200 |
| Swift `AnswerDocument`, 1 MB mixed, p95. Before: the same | 163.7 / 151.3 ms | 0.008 / 0.006 ms | 200 |
| Swift `parseAnswerMarkdown`, 1 MB table, median | 74.9 / 80.9 ms | 70.4 / 13.6 ms | 30 |

`n` is for the values after. In the rows with a whole parse for each update, the harness stopped earlier for the version before: 36 to 69 updates. The last row met a loaded machine in round 1: its fastest run took 15.3 ms.

### Work for each character

For 128 KB in pieces of 64 characters, the parser of 0.1.0 read 1,024 characters for each character of the text when the app had an `acceptReference`, or when the text had a citation, a lone star, a pipe in a paragraph, a list directly after a line, an indented second line, or an empty quote line. Now it reads 1.0 to 1.4.

In 0.2.0, an open row or item was read again for each piece. Rewindable local parse points now keep long open rows, list items, and headings linear. Characters read for each character of a 128 KB text without options, in pieces of 1 / 4 / 8 / 64 characters:

| Input | Length of a line | 0.1.0, stream | 0.2.0, document | Current (`b344f18`), document |
| --- | ---: | ---: | ---: | ---: |
| Paragraph | 57 | 5.8 / 2.2 / 1.6 / 1.1 | 5.6 / 2.2 / 1.6 / 1.1 | 5.5 / 2.2 / 1.6 / 1.1 |
| Table | 21 | 34.9 / 9.5 / 5.2 / 1.5 | 13.0 / 4.0 / 2.5 / 1.2 | 6.0 / 2.8 / 2.2 / 1.2 |
| Table with 8 columns | 139 | 147.4 / 37.6 / 19.3 / 3.3 | 71.7 / 18.7 / 9.8 / 2.1 | 5.3 / 2.9 / 2.4 / 1.8 |
| List | 26 | 17.4 / 5.2 / 3.1 / 1.3 | 17.3 / 5.2 / 3.1 / 1.3 | 7.0 / 3.8 / 2.7 / 1.3 |

These numbers do not grow with the answer. `node scripts/bench-document.mjs` prints the right column. [What still grows](LIMITS.md#costs-that-still-grow)

### Changes of version 2 (wire bytes)

Measured on a development machine (Apple M5 Pro, 15 cores, 48 GB, macOS 27.2, Node 24.24.0, commit `b344f18`), streaming one CJK character per step through `append` + `finish` and applying every JSON change on a receiver (verified by `node --test test-change-v2.mjs` and `ChangeV2Tests.swift`):

| Input (step = 1, UTF-8 JSON bytes) | v1 at 16,384 chars | v2 at 4,096 | v2 at 8,192 | v2 at 16,384 | v2 doubling ratios |
| --- | ---: | ---: | ---: | ---: | --- |
| Open table cell (`\| 1 \| 文… \|`) | 404,491,966 B | 436,347 B | 874,619 B | 1,770,328 B | 2.004x, 2.024x |
| Open list item (`- 文…`) | 404,589,072 B | 406,841 B | 812,345 B | 1,642,508 B | 1.997x, 2.022x |

Both versions produce identical snapshots after every step in TypeScript and Swift.

### Worst-case adversarial inputs (before `6095e57` → after `b344f18`)

Measured on the same development machine (Apple M5 Pro, Node 24.24.0, `n = 30` rounds after 3 warm-ups, `step = 1` character in `createAnswerDocument`; 4 KB `[x](https://` + `\` before is 1 run because `6095e57` was cubic). Linear 4 KB → 64 KB scaling in both characters read and characters copied (`<= 2.3x` per doubling across all adversarial shapes, in TypeScript and Swift) is verified by `node --test test-limits-linear.mjs` and `LimitsLinearTests.swift`.

| Input (step = 1) | `parsed` before → after | Median before → after | p95 before → after (`n = 30`) | Speedup |
| --- | ---: | ---: | ---: | ---: |
| Repeated `[a` (4 KB) | 8,394,752 → 376,147 | 147.70 → 14.48 ms | 149.29 → 15.27 ms | 10.2x |
| Unclosed `**` + `[x] ` (4 KB) | 8,402,946 → 290,695 | 229.33 → 16.33 ms | 238.63 → 17.02 ms | 14.0x |
| Open link dest + `\` (1 KB) | 335,676 → 132,888 | 118.01 → 1.79 ms | 121.79 → 2.28 ms | 65.9x |
| Open link dest + `\` (4 KB) | 4,292,412 → 139,032 | 6,783.74 (1 run) → 3.60 ms | — → 4.43 ms | 1,882.3x |
| Bare `#\n` + text (4 KB) | 8,402,948 → 142,087 | 28.05 → 4.81 ms | 30.33 → 5.70 ms | 5.8x |
| Trailing spaces on open line (4 KB) | 8,404,482 → 8,212 | 4.73 → 0.86 ms | 5.39 → 0.94 ms | 5.5x |

Normal-text paired AB/BA comparison against `6095e57` (`n = 30` rounds, 6 warm-ups, 64 KB inputs, steps 1 / 8 / 64, document and stream on the same machine): plain-text medians were `0.86x–1.01x` of baseline (document step 1: `55.86 → 53.47 ms`, p95 `58.28 → 60.14 ms`; step 64: `0.98 → 0.92 ms`, p95 `2.16 → 2.44 ms`) and CJK medians were `0.84x–1.00x` of baseline (document step 1: `62.74 → 62.94 ms`, p95 `67.74 → 68.38 ms`). Mixed short blocks at steps 8 and 64 were `1.15x–1.19x` of baseline in document mode (`12.66 → 14.57 ms` at step 8; `3.03 → 3.59 ms` at step 64).

### Write and reuse (`writeAnswerMarkdown` and `reuseAnswerBlocks`)

Measured on the same development machine (Apple M5 Pro, Node 24.24.0, commit `b344f18`, `n = 30` rounds after 3 warm-ups, 1 edited block in an answer of formatted paragraphs):

| Answer size | Old objects kept (`===`) | `writeAnswerMarkdown` median / p95 | `reuseAnswerBlocks` (blocks) median / p95 | `reuseAnswerBlocks` (snapshot) median / p95 |
| --- | ---: | ---: | ---: | ---: |
| 500 blocks | 499 of 500 | 0.17 / 0.19 ms | 0.34 / 0.37 ms | 0.41 / 0.49 ms |
| 5,000 blocks | 4,999 of 5,000 | 1.49 / 1.81 ms | 3.40 / 3.56 ms | 4.36 / 4.62 ms |

## Apply and draw

| Case | Before | After | n |
| --- | ---: | ---: | ---: |
| Apply a change to a 1 MB table, median | 2.9 / 5.8 ms | 0.04 / 0.05 ms | 30 |
| Add a node to 100,000 nodes, median | no such function | 0.07 / 0.08 ms | 30 |
| Update the DOM and layout, 100 KB table, median | 26.4 / 48.8 ms | 1.9 / 3.5 ms | 30 |
| The same, 100 KB list | 31.0 / 56.5 ms | 0.5 / 1.1 ms | 30 |
| The same, 100 KB paragraph | 13.7 / 24.9 ms | 1.8 / 5.2 ms | 30 |

"Before" draws the whole block for each patch. "After" does what the four ops say, and `applyAnswerChange` gives the same rows to a view such as the [DOM sample](EXAMPLES.md#draw-in-the-dom). Painting was not measured.

After one edit in 1,000 paragraphs, 999 blocks keep their object. With 0.1.0 none did. A new paragraph at the top is one op.

While 1,000 synthetic answers arrived one character at a time, no block vanished from a document and no block changed its type more than once. With the stream of 0.1.0, blocks vanished 1,770 times, and one block changed its type up to four times. Rows of a table without outer pipes, which these answers do not have, are in the tests: 100 rows in pieces of 1 to 16 characters, and 400 generated answers with both forms, without a block that vanishes.

## Memory

The heap of Node after a garbage collection, for one open answer of 1 MB:

| Input | One character at a time, stream | 64 characters at a time, document | Before, stream, one / 64 characters |
| --- | ---: | ---: | ---: |
| Code | 2.1 MB | 2.1 MB | 62.1 / 6.4 MB |
| Paragraph | 10.6 MB | 10.5 MB | 39.6 to 43.6 / 10.4 MB |
| Table | 27.7 MB | 26.8 MB | 61.3 to 65.3 / 27.3 MB |
| Mixed | 20.7 MB | **29.3 MB** | 22.0 / 21.0 MB |

A test of ten real minutes with 100 streams and 100 documents made 5,223,200 updates. Each one of the 5,223 checks against a full parse was right, and the heap stayed between 7.1 and 7.3 MB.

## Size

Shipped `dist/*.js` concatenated with gzip level 9 (`npm run test:integration`, Node 24.24.0): **44,782 B** (budget: 46,000 B). Bundles by esbuild 0.28.1, minified and with gzip level 9 (`b344f18`):

| What an app imports | 0.1.0 | Current |
| --- | ---: | ---: |
| `emptyAnswerSnapshot`, `applyAnswerChange` | | 4.6 kB |
| `createAnswerDocument` | | 24.0 kB |
| `parseAnswerMarkdown`, `createAnswerMarkdownStream` | 8.7 kB | 22.2 kB |
| The four content readers | | 2.2 kB |
| `writeAnswerMarkdown` | | 2.6 kB |
| `reuseAnswerBlocks` | | 1.3 kB |
| `writeAnswerMarkdown`, `reuseAnswerBlocks` | | 3.4 kB |
| Everything | 8.9 kB | 32.3 kB |

## What costs more than in 0.1.0

- The bundle of the old API is twice as large, because one engine now serves both APIs.
- `append` of a document takes 0.7 to 3.3 times as long as `append` of the 0.1.0 stream, 1 to 11 microseconds. It also makes the keys, the frozen nodes and the change.
- An answer of many small blocks needs more memory in a document, and more JSON, as the tables show.
