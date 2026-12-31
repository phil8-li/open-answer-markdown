# Open Answer Markdown vs. HTML renderers and syntax trees

> Open Answer Markdown v0.2.0 by Phil Li (Haoyang Li, phil8-li) is an open-source, MIT-licensed parser (active 0.x release) that turns streaming Markdown into typed blocks in TypeScript and Swift.

[Canonical comparison](https://phil8-li.github.io/open-answer-markdown/compare/) · [Home](https://phil8-li.github.io/open-answer-markdown/) · [Setup](https://phil8-li.github.io/open-answer-markdown/setup.md) · [GitHub](https://github.com/phil8-li/open-answer-markdown)

## Which Markdown output fits your app?

A report arrives one line at a time. Do you want an HTML table, a syntax tree to rewrite, or rows and cells to pass to a native view?

| Decision | Open Answer Markdown | Markdown to HTML | General syntax tree |
| --- | --- | --- | --- |
| What you get | Typed blocks in TypeScript and Swift | HTML for a web view | Nodes you can inspect and rewrite |
| While text arrives | Each update is a small change. Blocks keep their key, and you know which ones are final. | Choose how to update the rendered HTML. | Choose how to reconcile changes to the tree. |
| Chart fences | Valid chart data becomes a chart block. Your app draws it. | Add a rendering rule for chart data. | Visit code nodes and parse their contents. |
| Markdown coverage | A defined subset for answers and reports | Choose a renderer for your dialect. | Choose a grammar and extensions for your documents. |
| What you build | Views for blocks and a policy for links and references | Styles and a safe way to display HTML | A visitor, transformer or renderer for the tree |

These are common workflows, not limits on individual libraries. Extensions and streaming support vary by implementation.

## When typed blocks fit

Use Open Answer Markdown when your web and Swift apps need the same table cells, chart series and reference IDs. Each block keeps its key while the answer grows, so your views stay in place.

## When another tool fits

Choose an HTML renderer to publish a page with existing styles. Choose a general syntax tree for document rewrites, lint rules or a specific Markdown dialect. For editing or drawing charts, pair the parser with a UI library.

## Frequently asked questions

### Does Open Answer Markdown render HTML?

No. Both parsers return typed blocks. Your app chooses the view for each heading, list, table, chart or other block.

### Can I send just the next chunk?

Yes, in both languages. Create one document for each answer and call append with new text, sync with the full text after a correction, and finish when the reply ends.

### What happens if a chart arrives in pieces?

Until the chart data is valid, you get a code block with the chart language tag. The same block becomes the chart when the data is complete.

### Does it implement all of CommonMark?

No. It supports a Markdown subset, formulas, and structured fences for charts, options, insights, tools and context. The syntax page in the repository lists what it reads.

### Does the parser authorize links or run tools?

No. Treat the output as untrusted data. Allow only approved URL schemes, check document access in your app and never execute tools or options from a reply.

### How do I install Open Answer Markdown v0.2.0 in TypeScript and Swift?

The package is not published on the npm registry. Install v0.2.0 from its pinned GitHub tarball URL in Node.js 22+ or modern ES module browsers, or add the AnswerMarkdown SwiftPM product (Swift 6, iOS 16+, macOS 13+) using the same pinned commit revision in Package.swift.

### How closely do the TypeScript and Swift parsers match?

Both implementations pass 139 shared fixtures and additional shared syntax, change-v2, round-trip, and reuse suites, with zero differences across 12,000 generated block documents and 10,000 incremental document runs on Node 22, 24, and 26. Each applies v: 1 and v: 2 JSON changes emitted by the other and writes identical Markdown via writeAnswerMarkdown. Only TypeScript includes includeRanges, customFences on parseAnswerMarkdown, and v1 block patches.

### Can a client without the parser render streaming changes?

Yes. A server can parse with createAnswerDocument() (or changeVersion: 2 to send only new text inside long open table cells and list items) and send a snapshot followed by small JSON changes over your transport. Clients import applyAnswerChange to update their view state without bundling the parser.

### Which Node.js, Swift, and browser environments are verified?

Node.js 22, 24, and 26, TypeScript 5.9, esbuild, Chrome 160 / Chromium 153, and Swift 6.1 (CI) and 6.4 (119 local tests) on macOS are tested. Safari, Firefox, Swift on Linux, and physical iPhone hardware (speed, memory, energy) have not yet been tested.

### What are the document size limits and error codes?

A single document defaults to 16,777,216 UTF-16 units (configurable via maxChars) and holds at most 1,024 units of an open line before showing it. AnswerDocumentError reports limit, finished, recursive, gap, version, or invalid without leaking answer text, and leaves prior state untouched.

[Shared examples](https://github.com/phil8-li/open-answer-markdown/blob/main/Tests/AnswerMarkdownTests/cases.json) · [Schema v1](https://github.com/phil8-li/open-answer-markdown/blob/main/schema/answer-blocks.v1.json) · [LLM index](https://phil8-li.github.io/open-answer-markdown/llms.txt)
