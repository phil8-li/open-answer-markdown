---
name: Open Answer Markdown
tokens: {}
tokens:
  --light: "#ffdca0"
  --light-edge: "#fff4df"
  --mark: "rgba(255, 220, 160, 0.46)"
  --mark-strong: "rgba(235, 188, 114, 0.62)"
  --bar-new: "#925c14"
  --arc-lit: "#ffdca0"
  --arc-mid: "#4e3b20"
  --arc-shade: "#18130c"
  --paper: "#ffffff"
  --paper-soft: "#f5f5f5"
  --ink: "#0e1a20"
  --ink-2: "rgba(14, 26, 32, 0.72)"
  --ink-3: "rgba(14, 26, 32, 0.66)"
  --rule: "rgba(14, 26, 32, 0.08)"
  --rule-strong: "rgba(14, 26, 32, 0.14)"
  --stage: "#080808"
  --stage-raised: "#161616"
  --on-stage: "#fafafa"
  --on-stage-2: "rgba(255, 255, 255, 0.76)"
  --on-stage-3: "rgba(255, 255, 255, 0.6)"
  --stage-rule: "rgba(255, 255, 255, 0.1)"
  --stage-rule-strong: "rgba(255, 255, 255, 0.24)"
  --focus: "#1d4ed8"
  --focus-on-stage: "#fafafa"
  --font-sans: "\"Instrument Sans\", ui-sans-serif, system-ui, sans-serif"
  --font-mono: "\"Fragment Mono\", ui-monospace, monospace"
  --text-hero: "clamp(2.5rem, 5.6vw, 5.25rem)"
  --text-close: "clamp(2.75rem, 8vw, 8rem)"
  --text-section: "clamp(2rem, 4.5vw, 3.75rem)"
  --text-value: "clamp(1.75rem, 3.2vw, 2.75rem)"
  --text-lead: "1.125rem"
  --text-body: "1rem"
  --text-meta: "0.875rem"
  --w-thought: "800px"
  --w-rows: "980px"
  --w-proof: "1040px"
  --w-wide: "1200px"
  --gutter: "clamp(20px, 5vw, 64px)"
  --chapter: "clamp(80px, 10vw, 144px)"
  --thought-gap: "clamp(32px, 4vw, 56px)"
  --nav-h: "max(56px, 3.5rem)"
  --radius-control: "10px"
  --radius-code: "12px"
  --radius-stage: "clamp(14px, 1.8vw, 24px)"
  --ease-out: "cubic-bezier(0.16, 1, 0.3, 1)"
  --ease-in-out: "cubic-bezier(0.65, 0, 0.35, 1)"
  --grain-paper: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n' x='0' y='0' width='100%25' height='100%25'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .12 0 0 0 -.0495'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url%28%23n%29'/%3E%3C/svg%3E\")"
  --grain-stage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Cfilter id='n' x='0' y='0' width='100%25' height='100%25'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.7' numOctaves='2' seed='7' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 .17 0 0 0 -.0765'/%3E%3C/filter%3E%3Crect width='200' height='200' filter='url%28%23n%29'/%3E%3C/svg%3E\")"
---
# Open Answer Markdown

One centered thought per chapter, with one wider proof under it. A black hero holds still while white paper covers it. The page alternates white and soft gray paper through four middle chapters, then lifts off a black footer where the missing closing parenthesis from the hero returns taller than the screen.

## Product brief

- **Name and kind:** Open Answer Markdown, an MIT software library.
- **Category and audience:** streaming Markdown parsing for developers building chat and report views in TypeScript and Swift.
- **Location:** online, with no physical location. [Source and contact](https://github.com/phil8-li/open-answer-markdown/issues).
- **Facts and evidence:** the counts are in [entity.json](site/entity.json), and `site/aeo-audit.mjs` compares them with the tests. The numbers are in [performance](docs/PERFORMANCE.md).
- **Primary action:** add the closing parenthesis chunk to turn plain words into a working link. **Non-goals:** full CommonMark, HTML rendering, document resolution or tool execution.

## Six beats and their grounds

| Beat | Ground | What it shows | Why |
| --- | --- | --- | --- |
| 0. Hero | Obsidian (`--stage`) | A strip of Markdown link source in large mono type stopping short of `)`, lit by warm printing light (`--light`), above its plain-text label. | One unfinished line makes the parser's promise legible without cards or charts. One click feeds `)` to the real parser. |
| 1. Story | White (`--paper`) | Three pinned states: Unfinished, The last character, A working link. Each pairs source, rendered label and the exact JSON node. | Keeping the label on one baseline while the node gains `link`, `href` and `settled: true` shows the data, not only the look. |
| 2. Demo | Soft paper (`--paper-soft`) | Four sample tabs opening on the growing table, with a range slider, source, preview and key/type/final readout on a white frame. | A calm paper surface lets the reader separate package data from the preview drawn by this page. |
| 3. Start | White (`--paper`) | Two aligned columns for TypeScript and Swift, each with a pinned install line and the smallest working snippet from the README. | Both runtimes are real alternatives. Subgrid aligns matching rows across the pair. |
| 4. Facts | Soft paper (`--paper-soft`) | Four hairline-separated facts (value before label), test counts, one limit sentence, links and a closed build-from-source panel. | Readers see runtime requirements, shared fixtures and zero dependencies before checking deeper docs. |
| 5. Footer | Obsidian (`--stage`) | A monumental `)` taller than the screen encloses the finished link line, with warm light sliding along its inner curve. | The single missing character from the hero becomes the closing architecture of the page without covering the text. |

## Rules

| Rule | Why | Scope | Escape |
| --- | --- | --- | --- |
| Set prose in Instrument Sans and source or JSON in Fragment Mono, with ligatures disabled on code. | Raw Markdown and double hyphens must stay distinct and literal. | All pages | None. |
| Keep every raw color in the first `:root` block. Use `--light` on obsidian and `--mark` or `--bar-new` on paper. | Contrast stays readable on both grounds, and `site/check.mjs` enforces the token contract. | All stylesheets | None. |
| Draw output from the built parser in `dist/`, never stored demo HTML that drifts from code. | The examples document actual behavior. | Hero and demo | With scripts off, static markup matches the initial parsed state. |
| Label package data separately from what this page draws. | The parser returns typed blocks, not HTML or chart bars. | Story and demo | None. |
| Never draw a caret, float cards in the hero or animate on a loop. | The line waits as streamed data, not as a text box. | All pages | Reduced motion removes pinning and scroll scaling. |
| Disable interactive controls in HTML and enable them when JavaScript is ready. | Visitors see an honest state before scripts run or if loading fails. | Hero, demo and copy | Static `.copy` buttons enable via `family-motion.js`. |
| Keep public claims tied to a source file in the repository. | Tests, search metadata and docs stay aligned. | All copy | Qualify timings by workload, hardware and method. |

The tokens above mirror the first `:root` block of the stylesheet, written by `tokens-to-design.mjs` and checked by `site/check.mjs`. The page owns its views, not the parser package. To reproduce the build, see [Contributing](CONTRIBUTING.md).
