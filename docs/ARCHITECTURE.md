# Architecture

How the package works inside. To use it, read the [API](API.md).

## Data flow

```text
 text pieces ──▶ hold rule ──▶ engine ──▶ blocks ──▶ nodes ──▶ change ──▶ JSON ──▶ receiver ──▶ view
                 waits for     reads only  schema v1   key,      4 ops,    your      no parser    yours
                 a decision    new text                settled   revision  transport
```

`createAnswerMarkdownStream`, the API of 0.1.0, uses the same engine without the hold rule and gives blocks and v1 patches.

## Modules

| TypeScript | Swift | Content |
| --- | --- | --- |
| `answer-engine.ts`, internal | `AnswerMarkdownParser.swift`, `AnswerUnits.swift`, `AnswerJSON.swift` | The grammar and how it goes on from the last state |
| `answer-document.ts` | `AnswerDocument.swift` | Documents: keys, settled nodes, edits, ops |
| `answer-document-types.ts` | `AnswerDocumentTypes.swift` | Nodes, snapshots, changes, errors |
| `answer-change.ts` | `AnswerChange.swift` | The receiver. It imports no parser. |
| `answer-content.ts` | `AnswerContent.swift` | The content readers. They import no parser. |
| `write-markdown.ts` | `AnswerMarkdownWriter.swift` | Blocks to Markdown. The inline reader checks whether addresses can omit brackets. |
| `reuse-blocks.ts` | `AnswerBlockReuse.swift` | Old blocks in the place of equal new ones. It imports no parser. |
| `answer-markdown.ts` | | Options, blocks, v1 patches, mutable copies |
| `answer-shape.ts`, internal | | The fields of each block, and small functions that the validator, the engine, the receiver, the readers, the writer and the reuse of blocks share. It imports no parser. |
| `answer-chart.ts`, `schema.ts`, `types.ts` | `AnswerBlock.swift` | Block types and checks |

The two engines share no code. They share the test cases in `Tests/AnswerMarkdownTests/*.json`, and each reads generated answers of the other. `src/index.ts` exports by name; nothing from the engine or from `answer-shape.ts` is public.

## Who owns what

- **The document** owns the source text and its state. Its answers are frozen.
- **The receiver** owns nothing. It takes a snapshot and gives a new one that shares what did not change.
- **Your app** owns transport, storage, permission, link checks, drawing, and the life of each document. One document is one answer.

## Invariants

Tests prove each one, in both languages where it applies.

1. **The pieces do not matter.** Key, settled flag, block and facts of a node depend only on the text and its edits.
2. **An update equals a full read.** The engine gives what the whole grammar gives for the same text.
3. **`apply(before, change)` equals `snapshot()`** of the sender, also through JSON.
4. **Settled is final** until `sync` changes earlier text.
5. **Keys are unique** in a document, and a block that only grows keeps its key.
6. **All or nothing.** A call that throws changes nothing. A change applies completely or not at all.
7. **A callback never runs for a read that is thrown away,** and a document asks once for each line and each fence until a rewrite.
8. **A rejected reference** is in no node, change or error.
9. **Documents share no state.** There is no global state, no network and no log.
10. **TypeScript and Swift agree.** The one known exception is in [Compatibility](COMPATIBILITY.md#typescript-and-swift).
11. **Output of 0.1.0** stays the same with `legacyFences: true`.

## The engine

`readBlocks` in TypeScript and `BlockReader` in Swift are the whole grammar. The tests use a read of the whole text as the reference.

The engine keeps the finished blocks, the place where the open part starts, and one checkpoint for the open block: complete rows or items, final runs of a paragraph or a quote, or the body of a fence. An update reads the open end and the new text.

- A block is final when a blank line, a closing line, a divider or a heading without a pipe ends it, or when a later block starts on a complete line. In a table, the separator line must be complete too, if the line above it could still belong to the block before.
- Text in a paragraph is final up to the first opening mark that later text can still close.
- Lists of runs, items and rows only grow. A block remembers a length, not a copy. So an old snapshot stays right and costs nothing.
- An update makes a new state. The state becomes current after all callbacks have returned.
- Text is kept in flat pieces of 4,096 units. Without that, a megabyte that arrives one character at a time would keep a million small strings.

`settledCount` of the 0.1.0 stream still reports only the boundaries that 0.1.0 had.

Some text decides late. A line that starts with `$$` can become a formula when it ends, as a line that starts with `**` can become a heading: the state before the line stays beside the text until then. A bare address goes on until a character ends it, so the final text ends before it, and also before a scheme that is only half there. The retained text includes a preceding ASCII word character or both characters of a literal `](`, so the cut cannot turn text into a link. Each inline checkpoint remembers whether the current visible run already contained a scheme. The scanner skips later schemes until the next boundary while still reading styles and explicit links.

## The hold rule

A document parses only the text whose meaning is decided. [`scripts/hold-oracle.mjs`](../scripts/hold-oracle.mjs) says in 45 lines how much that is; the engine must agree with it. The shown length never goes back while text grows. It costs one line of delay for a table, and for the first line below a table. Without it, blocks appear, change their type and vanish.

## Edits

`sync` compares the texts exactly, never by a hash. It goes back to the last boundary before the first difference, and stops at the first boundary in the common end that the old text also had. Nodes before and after keep key and object. In between, old and new nodes pair by position while their types are equal. New nodes get a key with `.n`, so a key is never used twice for different blocks.

`finish` keeps the state from before it. A longer text after it goes on from there.

## Back to Markdown

The grammar removes no escape and keeps the text of each run as it was written. So the writer puts the marks back and has the source line again. It knows these exceptions:

- The lines of a paragraph were joined with a space. If the joined line starts another block, such as `42.` and then `rain`, line ends go back.
- Under such a `42.`, a line that is bold as a whole would be a heading. A line end goes back where neither part is such a line.
- The parser trims a reference. The writer puts a space or U+2028 after it when the text needs one: after a backslash, or where a line end stood.
- A list item of dashes would be a divider after `-`, so it gets `*`.
- A heading can have a line break other than LF only when its whole line is bold.
- A line end takes one CR before it, so a CR at the end of a code line is written twice.

A change of the grammar can add an exception. The round trips in `test-codec-reuse.mjs` find it, if the new marks are in their lists.

## Ops

The change compares each old and new node only from where the engine knows that they can differ. So its cost follows the new text, not the size of the block. The [four ops](API.md#changes) address positions, because the revision already fixes the order. In version 2 two of them can also name an item, a row or a cell. They are the same ops at another place, so a longer cell, a new run in a cell and a new cell need no names of their own. The engine keeps the runs of the open item or cell beside the block, and compares only those. JSON Patch was not used: it cannot add text to a string.

A Swift snapshot applies ops in place. The payload of a block leaves the enum before it changes, so that its arrays have one owner; a second reference makes a copy. If a later op of a change fails, the ops before it are undone.

## Swift and Unicode

The Swift parser reads UTF-16 units. It never uses `Character`, `==` on strings or regular expressions on the text: they hide a delimiter behind a combining mark, and they treat `é` and `e` with an accent as equal. `AnswerJSON` is as strict as `JSON.parse` and has no recursion.

## Extend it

There is no plugin system inside the grammar. Three ways exist: a fence parser of your app that returns a v1 block, a reader over blocks, or an `embed` fence that names something in your app.
