---
name: Open Answer Markdown
tokens:
  --light: "#ffb020"
  --light-2: "#ffb020"
  --light-at: "50% 60%"
  --light-2-at: "50% 60%"
  --paper: "#ffffff"
  --paper-raised: "#f5f5f5"
  --ink: "#0e1a20"
  --ink-2: "rgba(14, 26, 32, 0.72)"
  --ink-3: "rgba(14, 26, 32, 0.62)"
  --rule: "rgba(12, 16, 20, 0.08)"
  --rule-strong: "rgba(14, 26, 32, 0.14)"
  --stage: "#050505"
  --stage-section: "#080808"
  --stage-raised: "#121212"
  --on-stage: "#fafafa"
  --on-stage-2: "rgba(255, 255, 255, 0.82)"
  --on-stage-3: "rgba(255, 255, 255, 0.6)"
  --stage-rule: "rgba(255, 255, 255, 0.1)"
  --stage-rule-strong: "rgba(255, 255, 255, 0.2)"
  --focus: "#1d4ed8"
  --focus-on-stage: "#fafafa"
  --font-sans: "\"Instrument Sans\", ui-sans-serif, system-ui, sans-serif"
  --font-mono: "\"Fragment Mono\", ui-monospace, monospace"
  --text-poster: "clamp(2.75rem, 5.5vw, 4.5rem)"
  --text-section: "clamp(2rem, 4.5vw, 3.75rem)"
  --text-value: "clamp(1.0625rem, 1.5vw, 1.375rem)"
  --text-lead: "1.125rem"
  --text-body: "1rem"
  --text-meta: "0.875rem"
  --wrap: "1184px"
  --gutter: "clamp(20px, 5vw, 64px)"
  --section: "clamp(72px, 10vw, 152px)"
  --nav-h: "56px"
  --radius-control: "10px"
  --radius-code: "12px"
  --radius-frame: "clamp(16px, 3vw, 32px)"
  --radius-frame-super: "clamp(40px, 9vw, 128px)"
  --ease-out: "cubic-bezier(0.16, 1, 0.3, 1)"
  --ease-in-out: "cubic-bezier(0.65, 0, 0.35, 1)"
  --grain-paper: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n' x='0' y='0' width='100%25' height='100%25'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .12 0 0 0 -.0495'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url%28%23n%29'/%3E%3C/svg%3E\")"
  --grain-stage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n' x='0' y='0' width='100%25' height='100%25'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 .17 0 0 0 -.0765'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url%28%23n%29'/%3E%3C/svg%3E\")"
---
# Open Answer Markdown

A white report page rises out of a lit slot in a black room. Below the slot, Markdown that has not arrived yet waits in amber. Above it, the parser has already turned the same characters into a heading, a paragraph and part of a chart.

## Product brief

- **Name and kind:** Open Answer Markdown, an MIT software library.
- **Category and audience:** streaming Markdown parsing for developers building chat and report views in TypeScript and Swift.
- **Location:** online, with no physical location. [Source and contact](https://github.com/phil8-li/open-answer-markdown/issues).
- **Facts and evidence:** the counts are in [entity.json](site/entity.json), and `site/aeo-audit.mjs` compares them with the tests. The numbers are in [performance](docs/PERFORMANCE.md).
- **Primary action:** add the next chunk to the report. **Non-goals:** full CommonMark, HTML rendering, document resolution or tool execution.

## The page is one film

| Frame | What it shows | Why |
| --- | --- | --- |
| Hero, black | The page stands in the slot, leaning back 8 degrees. The chart has three of its six numbers. | The still picture must prove that an unfinished answer already has a shape. A finished chart would not. |
| Four paper sections | Demo, how to use it, what it does and where it stops, open source strip. | People learn the product on a calm page. Paper has no color, so nothing competes with the facts. |
| Footer, black | The page lies almost flat and close. The slot is dark. The last number is beside the line it came from. | It is the same object after the work is done. |

## Rules

| Rule | Why | Scope | Escape |
| --- | --- | --- | --- |
| Set text in Instrument Sans and source in Fragment Mono. Use the condensed bold cut only for the title, the closing line and the report. | Raw source must stay distinct from the answer. | All pages | None. |
| Use black only for the hero, the demo frame and the footer. Use ink for links and buttons on paper. | Two grounds make the change of scene clear. | All pages | None. |
| Use amber only inside black frames: the slot, waiting source, and whatever the last chunk changed. | The color then has one meaning: this has just arrived, or will arrive next. | Hero and demo | None. |
| Draw the output of the built parser, never stored HTML. | The examples document actual behavior. | Hero, demo and footer | With scripts off, a static copy of the first state stays. |
| Name the block on screen in the status, and say if it is final. | The page draws a chart before its data is complete, while the parser still returns code. The status says "chart preview from code" until the type changes. | Hero and demo | None. |
| Never draw a caret. Text does not bounce. The page rises once per chunk, in 420 ms. | Fake typing would suggest a text field. | All pages | Reduced motion shows the result at once. |
| Don't change public claims without a source. | Tests, search metadata and docs should agree. | All copy | Qualify sample timings by workload, hardware or platform and method. |

The tokens above mirror the first `:root` block of the stylesheet, and `site/check.mjs` compares them. The page owns its views, not the parser package. To reproduce the build, see [Contributing](CONTRIBUTING.md).
