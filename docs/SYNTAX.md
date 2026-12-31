# Syntax

The [shared cases](../Tests/AnswerMarkdownTests/cases.json) show the default output of `parseAnswerMarkdown` in both languages. Documents use [extended link and table rules](#links-and-tables-in-documents) and [more syntax](#more-syntax-in-documents). Unknown syntax stays as readable text.

## Blocks

| Write | Result | Notes |
| --- | --- | --- |
| `# T`, `## T`, `### T` | `heading`, level 1 to 3 | `####` is text. A whole line in bold, `**T**` or `**T:**`, is a heading of level 3. |
| `- a`, `* a`, `• a` | `list` | `+` is text |
| `1. a`, `1) a` | `list` with `ordered: true` | The written number is in `marks` of the node. |
| `> a` | `quote` | Lines join with one space. An inner `>` stays in the text. |
| `` ```js `` and a closing line | `code` with `lang` | [Fences](#fences) |
| A header line with `\|`, then `--- \| ---` | `table` | The default block parser requires two or more columns with at least two dashes each. [Documents](#links-and-tables-in-documents) also accept one column and escaped pipes. |
| `---`, `***`, `___` | `divider` | |
| Any other lines | `p` | Lines join with one space until a blank line. |

A list has one level. An item is one line: a second, indented line is a paragraph of its own. A list inside a list gives items with a larger `indent` in `marks`; [`answerListDepths`](API.md#content-readers) turns them into levels.

**Not read:** raw HTML, images (`![a](b)` gives `!` and a link), reference links, addresses without `http://` or `https://`, code by indentation, headings with an underline, hard line breaks, `_a_`, `__a__` and `~~a~~`. They stay as text.

## Text inside a block

| Write | Run |
| --- | --- |
| `**a**`, `*a*`, `` `a` `` | `bold`, `italic`, `code` |
| `[a](https://example.com)` | `link: true` and `href` |
| `[a](ref:doc-1)` | `ref: "doc-1"`, an ID for your app |

The first complete span wins, from left to right. Documents also read [emphasis around a link](#links-and-tables-in-documents), `***bold italic***` and bare `http://`/`https://` [addresses](#more-syntax-in-documents).

An odd number of backslashes before a star, a backtick, a bracket or the closing parenthesis of a destination makes it plain text. The backslashes stay in the text, and nothing changes the Unicode form. The default block parser splits cells at every pipe, including after a backslash and inside backticks.

While text arrives, an open mark at the end already counts: `**par` is shown as bold `par`, and `[the gui` as `the gui`. A star right after a letter, a number or an emoji does not open italics.

## Links and tables in documents

Documents always use the following rules. To use them with `parseAnswerMarkdown` or the TypeScript stream, set `extendedMarkdown: true`. The option defaults to false and has no effect with `legacyFences: true`. The [shared examples](../Tests/AnswerMarkdownTests/markdown-cases.json) give the exact blocks.

- In `[guide](docs_(v2)/intro)`, the destination is `docs_(v2)/intro`. Parentheses balance to any depth. An odd number of backslashes escapes either parenthesis and stays in the destination. While streaming, only the label shows until the outer parenthesis closes. Brackets inside code or formulas cannot start a pending link.
- In `**[site](a*b)**` the star in `a*b` belongs to the destination. The same rule applies to italics.
- `**[site](path)**` and `*[site](path)*` give one link run with `bold` or `italic`, even while the closing stars are still arriving. The link must fill the span. A whole bold line keeps its level 3 heading. In `**[site](path)**:` the colon stays outside the link.
- Nested labels such as `[a [b] c](path)` stay literal. An empty label cannot start a link, so `[]([a](b))` links only `a` to `b`.
- On finish, a destination cannot extend across a separate link recognized by the default parser, so `[draft](a(b) and [guide](docs_(v2)) later)` links only `guide` to `docs_(v2)`.
- In a table, `x\|y` gives one cell containing `x|y`, including inside backticks. An odd number of backslashes before a pipe removes one backslash and keeps the pipe. An even number leaves the pipe as a delimiter.
- A single column needs outer pipes on both the header and the separator, as below. A bare `---` stays a divider.

```text
| a |
| --- |
| 1 |
```

## More syntax in documents

These rules are on where the [link and table rules](#links-and-tables-in-documents) are: always in documents, and with `extendedMarkdown: true` in `parseAnswerMarkdown` and the TypeScript stream. The [shared examples](../Tests/AnswerMarkdownTests/syntax-extended-cases.json) also have text that each rule must leave alone.

- **Bold and italic.** `***a***` gives one run with `bold` and `italic`. A link that fills it is one link run with both. The opening mark is exactly three stars, and the text starts right after it. If the next star starts only one or two stars, the first star is text: `***a** b` gives `*` and bold `a`. While text arrives, `***a`, `***a*` and `***a**` show `a` in both styles.
- **A formula on one line,** only in documents. A line that is only `$$x$$` is the same block as the lines `$$`, `x` and `$$`: `code` with `lang: "math"`. It ends an open paragraph. Inside a sentence, an item, a quote, a cell or a heading, `$$x$$` stays a part of the text. If the line has a pipe and a separator line follows, it is the header of a table.
- **Fences of tildes.** `~~~` works as three backticks do, for [code and for the data tags](#fences): three or more tildes, closed by a line that has only tildes, at least as many. One kind of fence does not close with the other. If the opening line has one more tilde after the first ones, as in `~~~a~~~`, it is text. A backtick is allowed there. `~~a~~` stays text.
- **Empty items.** A complete line that is only `-`, `*` or `•` is an item with the text `""`. A number alone, `2.` or `2)`, is one when an ordered list is open directly before it, or when the number is 0 or 1. Else it stays text, because `42.` can be an answer. Under an open paragraph such a line belongs to the paragraph.
- **Bare addresses.** Start with `https://` or `http://`, in any case. Only the first scheme after a boundary can start a link. The visible run ends at whitespace (including tab and CR), a control (C0, DEL or C1), CJK punctuation listed below, or the end. A second scheme inside that run never starts a separate link, even after a style change or an invalid host. A link has the same spelling in `text` and `href`.
  - **Keep the whole address or leave it as text.** Before the first `/`, `?` or `#`, the host starts with an ASCII letter or digit and contains only ASCII letters, digits, dots and hyphens. It can have a colon and a decimal port. User information, escapes, Unicode hosts and bracketed IPv6 stay text. Explicit links keep their written destinations.
  - **Invisible characters.** U+00AD, U+200B–U+200F, U+202A–U+202E, U+2060–U+2064, U+2066–U+2069 and U+FEFF anywhere in the run prevent a bare link.
  - **Include visible labels.** Marks cannot end an address early. In `*https://a.example*:8080/p` and `https://a.example[txt](#)@b.example/p` the bare address stays text. The second example keeps the explicit link on `txt`.
  - **Unicode paths.** The marks `（）「」，。；：！？、` separate addresses. An opening `（` or `「` immediately after the host leaves it as text. In `https://example.org/资料。下一句` the link includes `/资料`. Without a separator, adjacent words belong to the path.
  - **Leave closing marks outside.** Remove trailing sentence punctuation, closing quotes and unmatched closing brackets in any order. In `‘https://a.example/a.’` the path is `/a`. Apostrophes inside a path and balanced parentheses stay in the link.
  - A letter, a digit or `_` right before it, or `](`, makes it text.
  - Code, formulas, links and styles that are complete come first. An address that fills a bold or italic text has that style too.
  - While text arrives, the address stays text until both its authority and its visible end are decided, or until `finish()`. It is also text after an open mark that already gives the end a style, such as `` `curl https://example.com -o ``. So no half address is ever a link.
  - These boundary rules do not validate the address. [Your app decides](LIMITS.md#what-your-app-must-do) which links it opens.

## Fences

A fence opens with three or more backticks and closes on a line that has only backticks, at least as many as the opening line. So a fence of four backticks can hold a sample with three. If the opening line has one more backtick after the first ones, as in `` ```npm install``` ``, it is text. An open fence runs to the end of the text. Documents also read [fences of tildes](#more-syntax-in-documents).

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

- **Formulas.** `\(a\)`, `\[a\]` and `$$a$$` inside a text are one plain run with their marks, so a star in a formula is not italics. A line that is only `$$` or `\[` opens a block that ends at `$$` or `\]`: `code` with `lang: "math"`. So does a line that is only [`$$a$$`](#more-syntax-in-documents). One `$` is a dollar.
- **Held text.** Before `finish`, the end of the text waits while its meaning is open: a list mark without text, a line with only `#`, backticks or tildes, an opening line of a fence, a line that starts with `|` until the next line says if it is a table, the line below a table until it has a `|` or ends, a line that starts with `$$` until text follows its second `$$` or it ends, half of a callout or task mark, and an ID in a `context` fence until its line is complete. A line over 1,024 UTF-16 units does not wait, except an ID.
- **A bold line** becomes a heading only when the line is complete.
- **A fence with no valid line** is code, as above.
- **Half of a surrogate pair** becomes U+FFFD when it cannot get its other half.

## Content that readers find

[`readAnswerContent`](API.md#content-readers) reads a block, `readAnswerInline` reads runs, and `readTaskItem` reads a list item. Without them, your app shows the text in the last column.

| Content | Write | Reader | Without it |
| --- | --- | --- | --- |
| Citation | `[` one to three digits `]`, so `[0]` to `[999]`, also `[01]`; or `[^id]` with 1 to 64 of `A-Z a-z 0-9 _ -` | `readAnswerInline` | The same text |
| Formula in a text | `\(a\)`, `\[a\]`, `$$a$$` | `readAnswerInline` | The text with its marks |
| Formula block | Lines `$$` and `$$`, or `\[` and `\]`, or a line that is only `$$a$$`, or a fence `math` | `readAnswerContent` | `code` |
| Callout | A quote that starts with `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]` | `readAnswerContent` | `quote` |
| Footnotes | A paragraph that starts with `[^id]:` | `readAnswerContent` | `p` |
| Diff | A fence `diff` | `readAnswerContent` | `code` |
| Reference to a file or a view | A fence `embed` with lines `name: value` | `readAnswerContent` | `code` |
| Task | An item that starts with `[ ] ` or `[x] ` | `readTaskItem` | The item with its brackets |

An `embed` fence needs `id` (1 to 256 units), `kind` (a lower-case letter, then at most 63 of `a-z 0-9 . -`) and `title` (at most 240 code points). `media` (at most 127 units), `bytes` (a whole number) and `fallback` (at most 2,000 code points) are optional. Other names are ignored. A line without a colon, or an empty value for one of these names, makes the whole fence plain code. The reader fetches nothing: your app decides what an ID means.
