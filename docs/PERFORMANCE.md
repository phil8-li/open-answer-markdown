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

| Input | Length of a line | 0.1.0, stream | 0.2.0, document | Current, document |
| --- | ---: | ---: | ---: | ---: |
| Paragraph | 57 | 5.8 / 2.2 / 1.6 / 1.1 | 5.6 / 2.2 / 1.6 / 1.1 | 5.5 / 2.2 / 1.6 / 1.1 |
| Table | 21 | 34.9 / 9.5 / 5.2 / 1.5 | 13.0 / 4.0 / 2.5 / 1.2 | 6.0 / 2.8 / 2.2 / 1.2 |
| Table with 8 columns | 139 | 147.4 / 37.6 / 19.3 / 3.3 | 71.7 / 18.7 / 9.8 / 2.1 | 5.3 / 2.9 / 2.4 / 1.8 |
| List | 26 | 17.4 / 5.2 / 3.1 / 1.3 | 17.3 / 5.2 / 3.1 / 1.3 | 7.0 / 3.8 / 2.7 / 1.3 |

These numbers do not grow with the answer. `node scripts/bench-document.mjs` prints the right column. [What still grows](LIMITS.md#costs-that-still-grow)

### Changes of version 2 (wire bytes)

Measured on a development machine (Apple M5 Pro, 15 cores, 48 GB, macOS 27.2, Node 24.24.0), streaming one CJK character per step through `append` + `finish` and applying every JSON change on a receiver (verified by `node --test test-change-v2.mjs` and `ChangeV2Tests.swift`):

| Input (step = 1, UTF-8 JSON bytes) | v1 at 16,384 chars | v2 at 4,096 | v2 at 8,192 | v2 at 16,384 | v2 doubling ratios |
| --- | ---: | ---: | ---: | ---: | --- |
| Open table cell (`\| 1 \| 文… \|`) | 404,491,966 B | 436,347 B | 874,619 B | 1,770,328 B | 2.004x, 2.024x |
| Open list item (`- 文…`) | 404,589,072 B | 406,841 B | 812,345 B | 1,642,508 B | 1.997x, 2.022x |

Both versions produce identical snapshots after every step in TypeScript and Swift.

### Marks that repeat

"Before" is commit `6095e57`, "after" is this version. Same development machine, Node 24.24.0, one character at a time in `createAnswerDocument`, n = 30 after 3 warm-up runs. The 4 KB row with `\` was cubic before, so its value before is one run. `node --test test-limits-linear.mjs` and `LimitsLinearTests.swift` check that these inputs, and the others in their lists, read and copy at most 2.3 times as much for twice the text, from 4 KB to 64 KB.

| Input | Characters read, before → after | Median, before → after | p95, before → after | Before / after |
| --- | ---: | ---: | ---: | ---: |
| Repeated `[a` (4 KB) | 8,394,752 → 378,432 | 151.00 → 11.97 ms | 153.92 → 12.78 ms | 12.6 |
| Unclosed `**` + `[x] ` (4 KB) | 8,402,946 → 292,560 | 232.40 → 12.84 ms | 237.90 → 13.71 ms | 18.1 |
| Unclosed `**` + `](` (4 KB) | 8,402,946 → 380,253 | 102.33 → 11.68 ms | 104.54 → 12.51 ms | 8.8 |
| Unclosed `**` + `\(` (4 KB) | 8,402,946 → 139,010 | 76.58 → 6.60 ms | 79.33 → 7.77 ms | 11.6 |
| Unclosed backtick + `](` (4 KB) | 8,398,849 → 378,480 | 126.84 → 15.04 ms | 128.45 → 15.51 ms | 8.4 |
| Repeated `*[` (4 KB) | 8,403,972 → 392,679 | 468.73 → 26.65 ms | 473.77 → 28.08 ms | 17.6 |
| Open link address + `\` (1 KB) | 335,676 → 132,888 | 115.69 → 1.75 ms | 118.92 → 2.21 ms | 66.0 |
| Open link address + `\` (4 KB) | 4,292,412 → 139,032 | 7,214.80 (1 run) → 4.02 ms | — → 4.84 ms | 1,793.8 |
| `#` alone on a line + text (4 KB) | 8,402,948 → 142,087 | 28.99 → 4.92 ms | 30.01 → 5.83 ms | 5.9 |
| Trailing spaces on an open line (4 KB) | 8,404,482 → 8,212 | 5.65 → 0.91 ms | 6.29 → 1.56 ms | 6.2 |

Lines of marks or digits, and marks after a complete link or label, were made linear later. "Before" is commit `0414cbc`. The method is the same: Node 24.24.0, 4 KB, one character at a time in `createAnswerDocument`, n = 30 for each version after 3 warm-up runs, in turns. The load average was 10 to 16. The last column is the largest growth of the characters read or copied for twice the text, from 4 KB to 64 KB, in TypeScript.

| Input (4 KB) | Characters read, before → after | Median, before → after | p95, before → after | Before / after | Growth |
| --- | ---: | ---: | ---: | ---: | ---: |
| A line of `-` after text | 7,873,049 → 5,147 | 71.86 → 2.28 ms | 78.42 → 3.33 ms | 31.6 | 1.97 |
| A line of backticks after text | 7,873,049 → 5,147 | 39.53 → 2.16 ms | 41.83 → 2.70 ms | 18.3 | 1.97 |
| A line of backticks in a fence | 7,875,118 → 13,358 | 73.66 → 6.10 ms | 76.14 → 6.53 ms | 12.1 | 1.78 |
| A line of only digits | 8,390,619 → 142,043 | 41.49 → 4.82 ms | 46.93 → 6.35 ms | 8.6 | 1.61 |
| `**[` + `](` | 8,402,948 → 378,859 | 270.76 → 16.21 ms | 288.30 → 17.82 ms | 16.7 | 1.96 |
| `*[a](b*` + `)` | 8,419,355 → 142,100 | 163.42 → 6.60 ms | 175.86 → 8.01 ms | 24.8 | 1.63 |
| `\(` at the start of a cell | 8,403,364 → 136,464 | 101.95 → 8.52 ms | 105.51 → 10.81 ms | 12.0 | 1.49 |
| `[!NOTE]` + `*[` | 8,419,356 → 247,850 | 512.06 → 21.72 ms | 561.78 → 25.74 ms | 23.6 | 1.94 |
| A backtick with `[x](y`, again and again | 1,297,005 → 116,589 | 80.57 → 5.63 ms | 99.35 → 7.05 ms | 14.3 | 1.42 |
| `**[x](a*b)** ` + `*` | 8,400,817 → 381,368 | 1,178.82 → 31.68 ms | 2,113.50 → 49.50 ms | 37.2 | 1.96 |
| `**[x](a*b)** ` + backticks | 8,443,981 → 381,380 | 970.48 → 19.95 ms | 992.80 → 22.96 ms | 48.6 | 1.96 |
| `**[x](a*b)** ` + `[a` | 8,400,817 → 379,162 | 273.06 → 16.83 ms | 279.27 → 17.88 ms | 16.2 | 1.96 |

In Swift the same inputs, and stars after `**[`, read 2.0 times as much or less for twice the text. `[]` again and again was cubic in Swift: 3,200 characters took more than 40 seconds, and now less than 1 second.

**These still grow with the square of their length,** because their output does. [Limits](LIMITS.md#costs-that-still-grow) has the whole list.

| Input | JSON of all changes, 2 KB → 4 KB | Characters read at 4 KB | Median at 4 KB |
| --- | ---: | ---: | ---: |
| The opening line of a fence, three backticks + `a` | 1,764,721 → 8,370,545 | 7,879,202 | 64.53 ms |
| `**[` + backticks | 2,269,242 → 8,734,778 | 8,402,948 | 376.60 ms |

Ordinary text against `6095e57`, in pairs with the order changed each time (n = 30 after 6 warm-up runs, 64 KB, pieces of 1, 8 and 64 characters, document and stream). The values are medians, after divided by before. They move by about 0.05 between runs:

| Text | Pieces of 1 | Pieces of 8 | Pieces of 64 |
| --- | ---: | ---: | ---: |
| ASCII without marks, document / stream | 0.96 / 0.99 | 1.02 / 0.98 | 0.99 / 0.86 |
| CJK without marks, document / stream | 1.02 / 1.00 | 0.99 / 0.99 | 0.92 / 0.91 |
| One paragraph with bold, italic and code, document / stream | 1.00 / 0.96 | 1.06 / 1.03 | 1.08 / 1.04 |
| Many short blocks, document / stream | 0.97 / 0.95 | 1.10 / 1.08 | 1.17 / 1.05 |
| One paragraph with many links, document | 1.06 | 1.22 | 1.26 |

The same comparison against `0414cbc`, with six texts of 64 KB: ASCII, CJK, styles, short blocks, links and lines (n = 24 after 4 warm-up runs). In TypeScript the medians are 0.98 to 1.10 times those before, except one value of 0.81. In Swift, one process for each version, the medians of 15 runs are 0.80 to 0.99 times those before, for five of the texts.

### Write and reuse (`writeAnswerMarkdown` and `reuseAnswerBlocks`)

Measured on the same development machine (Apple M5 Pro, Node 24.24.0, `n = 30` rounds after 3 warm-ups, 1 edited block in an answer of formatted paragraphs):

| Answer size | Old objects kept (`===`) | `writeAnswerMarkdown` median / p95 | `reuseAnswerBlocks` (blocks) median / p95 | `reuseAnswerBlocks` (snapshot) median / p95 |
| --- | ---: | ---: | ---: | ---: |
| 500 blocks | 499 of 500 | 0.18 / 0.20 ms | 0.33 / 0.38 ms | 0.42 / 0.71 ms |
| 5,000 blocks | 4,999 of 5,000 | 1.55 / 1.87 ms | 3.39 / 3.53 ms | 4.35 / 4.64 ms |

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

Shipped `dist/*.js` concatenated with gzip level 9 (`npm run test:integration`, Node 24.24.0): **45,706 B** (budget: 46,000 B). Bundles by esbuild 0.28.1, minified and with gzip level 9. They were measured before the last change of the engine, and not again:

| What an app imports | 0.1.0 | Current |
| --- | ---: | ---: |
| `emptyAnswerSnapshot`, `applyAnswerChange` | | 4.6 kB |
| `createAnswerDocument` | | 24.7 kB |
| `parseAnswerMarkdown`, `createAnswerMarkdownStream` | 8.7 kB | 22.9 kB |
| The four content readers | | 2.2 kB |
| `writeAnswerMarkdown` | | 2.6 kB |
| `reuseAnswerBlocks` | | 1.3 kB |
| `writeAnswerMarkdown`, `reuseAnswerBlocks` | | 3.4 kB |
| Everything | 8.9 kB | 33.0 kB |

## What costs more than in 0.1.0

- The bundle of the old API is twice as large, because one engine now serves both APIs.
- `append` of a document takes 0.7 to 3.3 times as long as `append` of the 0.1.0 stream, 1 to 11 microseconds. It also makes the keys, the frozen nodes and the change.
- An answer of many small blocks needs more memory in a document, and more JSON, as the tables show.

## Phones

No real-phone numbers exist yet because no physical phone was connected when these measurements were recorded. To measure time, `phys_footprint` memory, late frames, and Instruments Energy Log on a physical iPhone (Release build) with a synthetic long answer and wide table, run [`examples/phone-benchmark/`](../examples/phone-benchmark/README.md).
