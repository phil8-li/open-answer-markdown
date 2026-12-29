# Migration

## Upgrade from 0.1.0

Code for 0.1.0 compiles and runs without a change. The seven functions, the block schema v1 and the patches are the same. Three things in the output can differ:

1. **Code fences** close by [another rule](#the-fence-rule).
2. **Swift** now reads what TypeScript reads in rare cases where it differed: chart and insight JSON is as strict as `JSON.parse` (no trailing comma, no byte order mark, the last of two equal keys wins, exact numbers), and form feeds, other control characters and combining marks next to a delimiter are handled the same.
3. **A star after an emoji** no longer opens italics while text arrives. This fault was only on some versions of V8, for example in Node 26.

Then, for each screen that needs it, change to the document API:

| Before | After |
| --- | --- |
| `createAnswerMarkdownStream({ streaming: true })` | `createAnswerDocument()` |
| `stream.append(delta).patches` | `document.append(delta)`, one change |
| `applyAnswerBlockPatches(blocks, patches)` | `view = applyAnswerChange(view, change)`. The result is a new object, `view` is not edited. |
| `stream.diff(fullText)` | `document.sync(fullText)` |
| `parseAnswerMarkdown(text)` at the end | `document.finish()` |
| `blocks[i]`, with `i` as list key | `view.nodes[i].block`, with `view.nodes[i].key` as list key |
| Swift: `parseAnswerMarkdown(allText, options: .init(streaming: true))` for each update | `document.append(delta)` |

If a component needs plain blocks, give it `node.block`, or `answerSnapshotBlocks(view)`.

A document shows a little less text while it arrives, because [held text](SYNTAX.md#what-a-document-adds) waits. So `finish()` is not optional.

### A server and its clients

1. Update the clients first. They can read the patches of a 0.1.0 server.
2. Update the server. Let each client say that it reads changes with `v: 1`, for example in its request.
3. Send changes to those clients, and patches or blocks to the others.

### Send changes of version 2

A document sends version 1 until you ask for another. Version 2 needs fewer bytes for a long table row or list item. Receivers reject a version that they do not know, so the order matters:

1. Update all receivers. `applyAnswerChange` and Swift `apply` read both versions without an option.
2. Let each client say which versions it reads, for example in its request.
3. Create the document with `changeVersion: 2` when all of its clients read it. Snapshots do not change.

To go back, leave out the option.

## The fence rule

Since 0.2.0 a fence closes only on a line that has nothing but backticks, at least as many as the opening line. Version 0.1.0 closed it on every line that started with three backticks, and lost the rest of that line. So this text lost the word `js` and its frame:

`````markdown
````markdown
```js
run()
```
````
`````

A web app with one version and a phone with the other can show such an answer differently. Until all of them have 0.2.0, set the old rule on the new ones: `legacyFences: true` in `AnswerMarkdownOptions`, in TypeScript and in Swift. The document API always uses the new rule.

One case is still open: a `` ```js `` block directly in a `` ```markdown `` block, both with three backticks, ends at the first closing line. No text is lost, but the second part is outside of the block.

## Store answers

Store the source text. All versions read it, and the next version can read it better. Blocks and snapshots are a cache.

The package writes nothing, so an upgrade changes no stored data.

## Go back

1. Convert stored snapshots while 0.2.0 is installed: `answerSnapshotBlocks(snapshot)`, or Swift `snapshot.blocks`. Version 0.1.0 accepts the result. If you have the text, you can drop the snapshots.
2. Let the server send patches or blocks again.
3. Install the commit of 0.1.0: `c37d9e6`.

You can also go back for one part only: `legacyFences: true` for the fences, and the stream of 0.1.0 for the document API.

What gets lost: the keys, the settled flags, the numbers and levels of lists, and the shape of answers with nested fences. The text stays.

`npm run test:integration` repeats this way there and back with 139 answers.
