# Open Answer Markdown vs. HTML renderers and syntax trees

> Open Answer Markdown by Haoyang (Phil) Li (phil8-li) is an open-source, MIT-licensed parser that turns streaming Markdown into typed blocks in TypeScript and Swift.

[Canonical comparison](https://phil8-li.github.io/open-answer-markdown/compare/) · [Home](https://phil8-li.github.io/open-answer-markdown/) · [Setup](https://phil8-li.github.io/open-answer-markdown/setup.md) · [GitHub](https://github.com/phil8-li/open-answer-markdown)

## Which Markdown output fits your app?

A report arrives one line at a time. Do you want an HTML table, a syntax tree to rewrite, or rows and cells to pass to a native view?

| Decision | Open Answer Markdown | Markdown to HTML | General syntax tree |
| --- | --- | --- | --- |
| What you get | Typed blocks in TypeScript and Swift | HTML for a web view | Nodes you can inspect and rewrite |
| While text arrives | TypeScript emits patches. Swift parses the text so far. | Choose how to update the rendered HTML. | Choose how to reconcile changes to the tree. |
| Chart fences | Valid chart data becomes a chart block. Your app draws it. | Add a rendering rule for chart data. | Visit code nodes and parse their contents. |
| Markdown coverage | A defined subset for answers and reports | Choose a renderer for your dialect. | Choose a grammar and extensions for your documents. |
| What you build | Views for blocks and a policy for links and references | Styles and a safe way to display HTML | A visitor, transformer or renderer for the tree |

These are common workflows, not limits on individual libraries. Extensions and streaming support vary by implementation.

## When typed blocks fit

Use Open Answer Markdown when your web and Swift apps need the same table cells, chart series and reference IDs. On the web, apply patches to keep earlier blocks in place as the answer grows.

## When another tool fits

Choose an HTML renderer to publish a page with existing styles. Choose a general syntax tree for document rewrites, lint rules or a specific Markdown dialect. For editing or drawing charts, pair the parser with a UI library.

## Frequently asked questions

### Does Open Answer Markdown render HTML?

No. Both parsers return typed blocks. Your app chooses the view for each heading, list, table, chart or other block.

### Can I send just the next chunk?

In TypeScript, call stream.append(delta) for new text and stream.diff(fullText) for a correction. In Swift, pass the accumulated string with streaming enabled. Parse the complete text with streaming off when the reply ends.

### What happens if a chart arrives in pieces?

Until the chart data is valid, the parser can return a code block with the chart language tag. Keep the source text and parse again as more data arrives.

### Does it implement all of CommonMark?

No. It supports a Markdown subset plus structured fences for charts, options, insights, tools and context. Check the shared fixtures before relying on a specific syntax.

### Does the parser authorize links or run tools?

No. Treat the output as untrusted data. Allow only approved URL schemes, check document access in your app and never execute tools or options from a reply.

[Shared examples](https://github.com/phil8-li/open-answer-markdown/blob/main/Tests/AnswerMarkdownTests/cases.json) · [Schema v1](https://github.com/phil8-li/open-answer-markdown/blob/main/schema/answer-blocks.v1.json) · [LLM index](https://phil8-li.github.io/open-answer-markdown/llms.txt)
