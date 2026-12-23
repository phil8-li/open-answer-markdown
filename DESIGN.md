---
name: Open Answer Markdown
tokens:
  --bg: "#fbf9f5"
  --surface: "#ffffff"
  --text: "#1c1917"
  --text-2: "#57534e"
  --accent: "#b45309"
  --accent-text: "#9a3412"
  --accent-fill: "#9a3412"
  --accent-on: "#ffffff"
  --teal: "#00665b"
  --berry: "#9b2858"
  --amber: "#9a3412"
  --line: "color-mix(in srgb, var(--text) 14%, transparent)"
  --line-strong: "color-mix(in srgb, var(--text) 30%, transparent)"
  --accent-glow: "color-mix(in srgb, var(--accent) 12%, transparent)"
  --nav-frost: "color-mix(in srgb, var(--bg) 81%, transparent)"
  --tint: "color-mix(in srgb, var(--surface) 48%, var(--bg))"
  --font: "\"Inter\", -apple-system, BlinkMacSystemFont, \"Segoe UI\", system-ui, sans-serif"
  --display: "\"Instrument Sans\", var(--font)"
  --mono: "ui-monospace, \"SF Mono\", SFMono-Regular, Menlo, Consolas, monospace"
  --wrap: "1120px"
  --wrap-wide: "1240px"
  --gutter: "clamp(16px, 4vw, 40px)"
  --section: "clamp(72px, 9vw, 128px)"
  --head-gap: "clamp(28px, 3.6vw, 44px)"
  --tabs-gap: "clamp(18px, 2vw, 26px)"
  --radius-control: "10px"
  --radius-shot: "14px"
  --frame-inset: "6px"
  --radius-frame: "20px"
  --radius-tab-rail: "12px"
  --radius-tab: "9px"
  --radius-track: "8px"
  --radius-thumb: "4px"
  --frost: "blur(18px) saturate(1.6)"
  --ease-out: "cubic-bezier(0.23, 1, 0.32, 1)"
  --ease-in-out: "cubic-bezier(0.77, 0, 0.175, 1)"
  --ease-hover: "cubic-bezier(0.4, 0, 0.2, 1)"
---
# Open Answer Markdown

An ivory reading surface pairs each raw line with the block it creates. The cursor, plot and insertion point share one ink. The ruled sheet bends only where a reader points.

## Product brief

- **Name and kind:** Open Answer Markdown, an MIT software library.
- **Category and audience:** streaming Markdown parsing for developers building chat and report views in TypeScript and Swift.
- **Location:** online, with no physical location. [Source and contact](https://github.com/phil8-li/open-answer-markdown/issues).
- **Facts and evidence:** 139 shared fixtures, 167 Node tests, 1000 generated cases and zero runtime dependencies. See [testing](docs/TESTING.md), [package metadata](package.json) and the [benchmark](bench.mjs).
- **Primary action:** try the playground. **Brand:** use the wordmark in accent ink with the baseline and caret symbol. **Non-goals:** full CommonMark, HTML rendering, document resolution or tool execution.

## Rules

| Rule | Why | Scope | Escape |
| --- | --- | --- | --- |
| Use Instrument Sans for headings and Inter for controls. Keep code in the system monospace. | Raw source must stay distinct from the answer. | All pages | Native code and selection UI can inherit platform fonts. |
| Use the root palette and concentric insets. Don't shade ordinary cards with shadows. | Preserve contrast and grouping at small sizes. | Both themes | Only the floating inspector gets a shadow. |
| Keep ruled ink in the hero and footer. Never hide the answer behind motion. | A still sheet must be legible before the first interaction. | Home | Static gradients replace the GPU layer. Reduced motion removes all scroll travel. |
| Render the built parser output, not stored HTML. | The examples document actual behavior. | Playground and specimens | With scripts off, keep a static sample and links to Markdown. |
| Don't change public claims without a source. | Tests, search metadata and docs should agree. | All copy | Qualify sample timings by workload, hardware or platform and method. |

The default tokens above mirror the stylesheet. Dark tokens and swatches are runtime overrides. The host owns the two example renderers, not the parser package. To reproduce the build, see [Contributing](CONTRIBUTING.md).
