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
| Paragraph | 57 | 5.8 / 2.2 / 1.6 / 1.1 | 5.6 / 2.2 / 1.6 / 1.1 | 5.8 / 2.2 / 1.6 / 1.1 |
| Table | 21 | 34.9 / 9.5 / 5.2 / 1.5 | 13.0 / 4.0 / 2.5 / 1.2 | 6.2 / 2.8 / 2.2 / 1.2 |
| Table with 8 columns | 139 | 147.4 / 37.6 / 19.3 / 3.3 | 71.7 / 18.7 / 9.8 / 2.1 | 5.8 / 2.9 / 2.4 / 1.8 |
| List | 26 | 17.4 / 5.2 / 3.1 / 1.3 | 17.3 / 5.2 / 3.1 / 1.3 | 9.2 / 3.8 / 2.7 / 1.3 |

These numbers do not grow with the answer. `scripts/bench-document.mjs` prints the right column. [What still grows](LIMITS.md#costs-that-still-grow)

### Open rows, list items, headings and unclosed markers

Measured offline with `node --expose-gc scripts/bench-open-tail.mjs` in alternating AB/BA order against `59192b9` (2 warm-ups, 7 measured rounds, `n = 7`, Linux x86_64, Node 24.23.0; no mobile hardware was measured). Step = 1 character (`acceptReference` false and true produced identical parse counts):

| Input (step = 1) | 8K parsed / reparsed before → after | 4K→8K→16K doubling | 16K p50 ms before → after | 16K p95 ms (n = 7) | 16K wire UTF-8 |
| --- | --- | --- | --- | --- | --- |
| Table open row, document | 33,644,012 → 162,389 (-99.52%) | 1.11x / 1.20x | 292.6 → 118.2 ms (2.47x) | 322.1 → 140.8 ms | 404.5 MB (0%) |
| Table open row, stream | 33,636,088 → 154,465 (-99.54%) | 1.09x / 1.16x | 257.8 → 86.6 ms (2.98x) | 272.6 → 95.5 ms | 404.9 MB (0%) |
| Unclosed `**`, document | 33,583,106 → 147,201 (-99.56%) | 1.06x / 1.11x | 1,883.4 → 52.2 ms (36.05x) | 2,150.7 → 53.1 ms | 1.54 MB (0%) |
| Unclosed `**`, stream | 33,574,915 → 139,010 (-99.59%) | 1.03x / 1.06x | 1,443.9 → 69.3 ms (20.83x) | 1,543.3 → 96.8 ms | 404.0 MB (0%) |
| Open list item, document | 33,583,106 → 162,565 (-99.52%) | 1.11x / 1.20x | 412.4 → 150.9 ms (2.73x) | 436.2 → 169.5 ms | 404.6 MB (0%) |
| Open link destination, doc | 33,665,114 → 147,224 (-99.56%) | 1.06x / 1.11x | 2,026.1 → 39.1 ms (51.88x) | 2,293.3 → 43.9 ms | 0.54 MB (0%) |
| Plain text control, document | 154,370 → 154,370 (0%) | 1.09x / 1.16x | 53.8 → 59.0 ms (0.91x) | 74.9 → 63.8 ms | 1.49 MB (0%) |

Retained GC heap across 32 live open instances at 8K (`step = 64`) adds about 18 KB/instance for open table rows and list items (one active-row checkpoint copy), 5.2 KB/instance for unclosed `**`, and 0.8 KB/instance for open links. On Linux with Swift 6.2.3 (`-O`, step = 1, 16K), single-run reference times dropped from 428 → 13 ms (table cell), 17,552 → 13 ms (`x|` row), 530 → 13 ms (list item), 1,855 → 27 ms (`**` paragraph), 1,287 → 20 ms (link destination), and 833 → 14 ms (heading), while plain text stayed 29 → 28 ms; macOS, iOS, and Swift 6.0/6.1 were not timed locally.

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

Bundles by esbuild 0.28.1, minified and with gzip:

| What an app imports | 0.1.0 | 0.2.0 |
| --- | ---: | ---: |
| `emptyAnswerSnapshot`, `applyAnswerChange` | | 4.1 kB |
| `createAnswerDocument` | | 19.2 kB |
| `parseAnswerMarkdown`, `createAnswerMarkdownStream` | 8.7 kB | 17.6 kB |
| The four content readers | | 2.3 kB |
| Everything | 8.9 kB | 26.8 kB |

## What costs more than in 0.1.0

- The bundle of the old API is twice as large, because one engine now serves both APIs.
- `append` of a document takes 0.7 to 3.3 times as long as `append` of the 0.1.0 stream, 1 to 11 microseconds. It also makes the keys, the frozen nodes and the change.
- An answer of many small blocks needs more memory in a document, and more JSON, as the tables show.
