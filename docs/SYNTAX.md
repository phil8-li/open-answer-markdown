# Syntax

What the parser reads, in both languages. It is a subset of Markdown that gives the same result in TypeScript and in Swift, plus fences for data. Unknown syntax stays as readable text. The [shared cases](../Tests/AnswerMarkdownTests/cases.json) show the exact blocks.

## Blocks

| Write | Result | Notes |
| --- | --- | --- |
| `# T`, `## T`, `### T` | `heading`, level 1 to 3 | `####` is text. A whole line in bold, `**T**` or `**T:**`, is a heading of level 3. |
| `- a`, `* a`, `• a` | `list` | `+` is text |
| `1. a`, `1) a` | `list` with `ordered: true` | The written number is in `marks` of the node. |
| `> a` | `quote` | Lines join with one space. An inner `>` stays in the text. |
| `` ```js `` and a closing line | `code` with `lang` | [Fences](#fences) |
| A header line with `\|`, then `--- \| ---` | `table` | At least two columns, and at least two dashes in each. A `\|` always ends a cell, also after a backslash and inside backticks. |
| `---`, `***`, `___` | `divider` | |
| Any other lines | `p` | Lines join with one space until a blank line. |

A list has one level. An item is one line: a second, indented line is a paragraph of its own. A list inside a list gives items with a larger `indent` in `marks`; [`answerListDepths`](API.md#content-readers) turns them into levels.

**Not read:** raw HTML, images (`![a](b)` gives `!` and a link), reference links, automatic links, `~~~` fences, code by indentation, headings with an underline, hard line breaks, `_a_`, `__a__` and `~~a~~`. They stay as text.

## Text inside a block

| Write | Run |
| --- | --- |
| `**a**`, `*a*`, `` `a` `` | `bold`, `italic`, `code` |
| `[a](https://example.com)` | `link: true` and `href` |
| `[a](ref:doc-1)` | `ref: "doc-1"`, an ID for your app |

Marks do not nest. The first complete span wins, from left to right.

An odd number of backslashes before a star, a backtick, a bracket or the closing parenthesis of a destination makes it plain text. The backslashes stay in the text, and nothing changes the Unicode form. A backslash does not escape a table separator or a fence.

While text arrives, an open mark at the end already counts: `**par` is shown as bold `par`, and `[the gui` as `the gui`. A star right after a letter, a number or an emoji does not open italics.

## Fences

A fence opens with three or more backticks and closes on a line that has only backticks, at least as many as the opening line. So a fence of four backticks can hold a sample with three. If the opening line has one more backtick after the first ones, as in `` ```npm install``` ``, it is text. An open fence runs to the end of the text.

The first word after the backticks is the language, or one of these tags. The case of the tag does not matter.

| Tag | Content | Block |
| --- | --- | --- |
| `chart` | One JSON object: `title`, `kind` (`bar`, `line`, `area`, `pie`), `labels`, `series` | `chart` |
| `options` | One line for each: `label :: prompt :: reason`. The first line with a reason is recommended. | `options` |
| `insights` | One line for each: `label :: value :: description :: [action](url)`, or [JSON](#insights-as-json) | `insights` |
| `tools` | One line for each: `tool :: target` | `tools` |
| `context` | One ID for each line. Your app [decides](API.md#callbacks) which ones appear. | `context` |

`````markdown
```chart
{"title":"Rain","kind":"bar","labels":["Mon","Tue"],"series":[{"label":"mm","values":[3,5]}]}
```

```options
Compare :: Compare both days :: You asked for the trend
Stop
```

```insights
Total :: 8 mm :: two days :: [Open](https://example.com/rain)
```

```tools
weather.search :: June
```

```context
doc-1
```
`````

A chart has 1 to 200 labels and 1 to 12 series. Each series has a label and one finite number for each label. Titles and labels have at most 240 characters (Unicode code points) and are not blank. A pie has one series without negative values.

If a line is not valid, the block does not have it, and `dropped` of the node counts it. If no line is valid, a document shows the fence as code. `parseAnswerMarkdown` gives a chart as code, and leaves out the other four.

### Insights as JSON

The fence can also hold one JSON object, or an array of them. `label` and `value` are strings that are not blank. `description` and `action` are optional, and an `action` needs both `label` and `href`.

````markdown
```insights
[
  {"label":"Total","value":"8 mm","description":"two days","action":{"label":"Open","href":"https://example.com/rain"}},
  {"label":"Dry days","value":"0"}
]
```
````

This is not the shape of the block: an object with `items` around the array has no `label`, so the fence is code.

## What a document adds

`createAnswerDocument` and Swift `AnswerDocument` read the same syntax, with these differences from `parseAnswerMarkdown`:

- **Formulas.** `\(a\)`, `\[a\]` and `$$a$$` inside a text are one plain run with their marks, so a star in a formula is not italics. A line that is only `$$` or `\[` opens a block that ends at `$$` or `\]`: `code` with `lang: "math"`. One `$` is a dollar.
- **Held text.** Before `finish`, the end of the text waits while its meaning is open: a list mark without text, a line with only `#` or backticks, an opening line of a fence, a line that starts with `|` until the next line says if it is a table, the line below a table until it has a `|` or ends, half of a callout or task mark, and an ID in a `context` fence until its line is complete. A line over 1,024 UTF-16 units does not wait, except an ID.
- **A bold line** becomes a heading only when the line is complete.
- **A fence with no valid line** is code, as above.
- **Half of a surrogate pair** becomes U+FFFD when it cannot get its other half.

## Content that readers find

[`readAnswerContent`](API.md#content-readers) reads a block, `readAnswerInline` reads runs, and `readTaskItem` reads a list item. Without them, your app shows the text in the last column.

| Content | Write | Reader | Without it |
| --- | --- | --- | --- |
| Citation | `[` one to three digits `]`, so `[0]` to `[999]`, also `[01]`; or `[^id]` with 1 to 64 of `A-Z a-z 0-9 _ -` | `readAnswerInline` | The same text |
| Formula in a text | `\(a\)`, `\[a\]`, `$$a$$` | `readAnswerInline` | The text with its marks |
| Formula block | Lines `$$` and `$$`, or `\[` and `\]`, or a fence `math` | `readAnswerContent` | `code` |
| Callout | A quote that starts with `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` | `readAnswerContent` | `quote` |
| Footnotes | A paragraph that starts with `[^id]:` | `readAnswerContent` | `p` |
| Diff | A fence `diff` | `readAnswerContent` | `code` |
| Reference to a file or a view | A fence `embed` with lines `name: value` | `readAnswerContent` | `code` |
| Task | An item that starts with `[ ] ` or `[x] ` | `readTaskItem` | The item with its brackets |

An `embed` fence needs `id` (1 to 256 units), `kind` (a lower-case letter, then at most 63 of `a-z 0-9 . -`) and `title` (at most 240 code points). `media` (at most 127 units), `bytes` (a whole number) and `fallback` (at most 2,000 code points) are optional. Other names are ignored. A line without a colon, or an empty value for one of these names, makes the whole fence plain code. The reader fetches nothing: your app decides what an ID means.
