// Run with Node 24. The home page is authored by hand except for the JSON-LD region.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import entity from './entity.json' with { type: 'json' }
import pkg from '../package.json' with { type: 'json' }

const { name, owner, url, codeRepository: repo, updatedDate, facts, comparison: compare } = entity
const source = `${repo}/blob/main/`
const image = `${url}og.jpg`
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const file = path => new URL(path, import.meta.url)
const start = '<!-- AEO:JSONLD:START -->'
const end = '<!-- AEO:JSONLD:END -->'

function metadata(comparison = false) {
  const { title, description } = comparison ? compare : entity
  const canonical = comparison ? `${url}compare/` : url
  const ref = id => ({ '@id': `${url}#${id}` })
  const graph = [
    { '@type': 'Person', ...ref('author'), ...owner },
    { '@type': 'WebSite', ...ref('site'), name, url, publisher: ref('author'), inLanguage: 'en' },
    {
      '@type': 'SoftwareSourceCode', ...ref('parser'), name, url, codeRepository: repo,
      description: entity.description, author: ref('author'), license: `${source}LICENSE`,
      programmingLanguage: ['TypeScript', 'Swift'], version: pkg.version, image,
    },
    {
      '@type': 'WebPage', '@id': `${canonical}#page`, url: canonical, name: title, description,
      about: ref('parser'), isPartOf: ref('site'), inLanguage: 'en', dateModified: updatedDate,
    },
  ]
  if (comparison) graph.push({
    '@type': 'FAQPage', '@id': `${canonical}#faq`, isPartOf: { '@id': `${canonical}#page` },
    mainEntity: compare.faq.map(([question, answer]) => ({
      '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer },
    })),
  })
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }, null, 2).replaceAll('<', '\\u003c')
  return `${start}\n  <script type="application/ld+json">\n${json}\n  </script>\n  ${end}`
}

function homeHTML() {
  const html = readFileSync(file('index.html'), 'utf8')
  const a = html.indexOf(start), b = html.indexOf(end)
  if (a < 0 || b < a || b > html.indexOf('</head>') || a !== html.lastIndexOf(start) || b !== html.lastIndexOf(end)) {
    throw new Error('Expected one ordered pair of AEO:JSONLD markers inside the home page head')
  }
  return html.slice(0, a) + metadata() + html.slice(b + end.length)
}

const summary = `${name} by ${owner.name} (${owner.alternateName}) is an open-source, MIT-licensed parser that turns streaming Markdown into typed blocks in TypeScript and Swift.`
const coverage = `${facts.fixtures} shared fixtures, ${facts.tests} Node tests, ${facts.corpus} generated cases and ${facts.dependencies} runtime dependencies.`
const clone = `git clone ${repo}.git\ncd open-answer-markdown`
const test = `npm ci\nnpm run typecheck && npm test`
const boundary = 'Treat every block as untrusted data. Check URL schemes and authorize document access in the host. Never execute tools or options from a reply.'
const docs = `- [API, block shapes and error handling](${repo}#readme)
- [Schema v1](${source}schema/answer-blocks.v1.json)
- [Shared examples](${source}Tests/AnswerMarkdownTests/cases.json)
- [Architecture](${source}docs/ARCHITECTURE.md)
- [Testing and benchmark procedure](${source}docs/TESTING.md)
- [Contributing](${source}CONTRIBUTING.md)
- [MIT license](${source}LICENSE)`

const overview = `# ${name}

> ${summary}

[Home](${url}) · [Setup](${url}setup.md) · [Comparison](${url}compare/index.md) · [GitHub](${repo}) · [LLM index](${url}llms.txt)

## ${entity.headline}

${entity.audience}

Both parsers handle a Markdown subset with headings, lists, quotes, code, tables, dividers and inline marks. Structured fences describe charts, options, insights, tools and context. A chart block contains labels and series for your view to draw.

## Inspect an answer one chunk at a time

In the [playground](${url}#demo), scrub through an unfinished link, edit an earlier line and compare the rendered answer with the AST JSON and patch log. Try a Unicode report, options and insights, tool descriptions and context references, or a custom TypeScript fence. Optional ranges show UTF-16 and UTF-8 offsets.

For example, the TypeScript stream receives these chunks:

\`\`\`js
import { createAnswerMarkdownStream } from '${pkg.name}'

const stream = createAnswerMarkdownStream({ streaming: true })
stream.append('# Forecast\\n\\n') // append heading at index 0
stream.append('- Ra')           // append list at index 1
stream.append('in')             // replace list at index 1
\`\`\`

The heading stays in place. The finished answer has these v1 blocks:

\`\`\`json
[{"type":"heading","level":1,"runs":[{"text":"Forecast"}]},{"type":"list","items":[[{"text":"Rain"}]]}]
\`\`\`

Streaming mode can close unfinished bold, italic, code and link syntax for display without changing the source. Compare streaming and settled modes in the sample answer at the bottom of the page. Its controls also change the chunk speed, reference filter and custom fence handler.

${boundary}

## What does a full reparse cost?

The [browser benchmark](${url}#performance) compares incremental append with full reparsing over the same 200 chunks, checks the final blocks and excludes rendering. An unfinished block can still leave a long suffix to reparse.

In a separate [repository benchmark](${repo}#benchmarks--differential-corpus), TypeScript append took a median 15.891 ms across 200 chunks of a 500 KiB report (7,740 blocks, Node 24.23.0, Linux x64, 11 measured runs). This measures patch generation, not display time or Swift performance. Results depend on input and device.

## Test coverage

${coverage} See [verification steps](${source}docs/TESTING.md).

## Get started from source

For TypeScript use Git, Node.js 22 or newer and npm:

\`\`\`sh
${clone}
${test}
\`\`\`

For Swift 6 run \`swift test\` in the checkout instead of the npm commands. See the [coding-agent setup guide](${url}setup.md) for integration and troubleshooting.

## Help both parsers agree

[Report a bug or propose a fixture](${repo}/issues/new) with a small synthetic example and the expected blocks. Add a regression case when sending a fix.

${docs}
`

const setup = `# ${name} setup for developers and coding agents

> ${summary}

[Home](${url}) · [Overview](${url}index.md) · [Comparison](${url}compare/index.md) · [Source](${repo})

## 1. Choose a toolchain and clone

Use Git. For TypeScript, check \`node --version\` (22 or later; CI uses 24) and \`npm --version\`. For Swift, check \`swift --version\` (Swift 6). A Swift-only checkout does not require npm. If already in the repository, skip cloning and work from its root.

\`\`\`sh
${clone}
\`\`\`

## 2. Build and verify the implementation you need

### TypeScript

\`\`\`sh
${test}
node example.mjs
npm pack --dry-run
\`\`\`

The tests build the package first. Expect ${facts.tests} Node tests, including the ${facts.fixtures} shared fixtures and a ${facts.corpus}-case generated corpus. The example prints a Forecast heading and a Rain list. Check that the archive contains dist and schema. Keep site assets out of the package.

For a local install, run \`npm install ../open-answer-markdown\` from a sibling npm project **after** building. For a distribution test, follow the [clean archive install](${source}docs/TESTING.md#distribution-check). The ESM entry point is \`${pkg.name}\` and the JSON Schema export is \`${pkg.name}/schema/v1\`.

### Swift

\`\`\`sh
swift test
\`\`\`

Expect the native tests to finish without failures, including the fixture loop. Add this checkout as a local Swift package and link the AnswerMarkdown product (iOS 16+ or macOS 13+ on Apple platforms).

\`\`\`swift
import AnswerMarkdown
let partial = parseAnswerMarkdown("# Forecast\\n\\n- Ra", options: .init(streaming: true))
let finalBlocks = parseAnswerMarkdown("# Forecast\\n\\n- Rain")
\`\`\`

## 3. Connect a stream

Decode the transport into text first. In Swift pass all text received so far. In TypeScript keep one stream per answer and apply each update in order:

\`\`\`js
import { createAnswerMarkdownStream, applyAnswerBlockPatches, parseAnswerMarkdown, validateAnswerBlocks } from '${pkg.name}'

const stream = createAnswerMarkdownStream({ streaming: true })
const visible = []
let text = ''
for (const delta of ['# Forecast\\n\\n', '- Ra', 'in']) {
  text += delta
  applyAnswerBlockPatches(visible, stream.append(delta).patches)
}
const finalBlocks = parseAnswerMarkdown(text)
const check = validateAnswerBlocks(finalBlocks)
if (!check.valid) throw new Error(JSON.stringify(check.errors))
\`\`\`

Use \`stream.diff(fullText)\` for a correction. Reserve append for new text. Rebuild from the full snapshot after a missed update. Finish with a settled parse; if you use a custom reference policy, supply the same predicate in both modes.

${boundary}

## 4. Handle failures

- Build fails: confirm the checkout root, Node version and lockfile, then run \`npm ci\` and \`npm run build\`. Do not edit generated JavaScript to fix TypeScript errors.
- Missing Swift toolchain: report native tests as skipped. Run them on a Swift 6 host.
- Invalid chart: keep the source. Malformed data can produce a code block; try again once the full chart arrives. Reject invalid stored blocks using the validator’s error paths.
- Test mismatch: record the failing command, versions, smallest synthetic input and expected blocks in an [issue](${repo}/issues). Keep private replies out of fixtures.

## Project references

${docs}
`

const llms = `# ${name}

> ${summary}

${coverage} Schema v1 describes the output. TypeScript accepts deltas and emits patches; Swift parses accumulated text. The host renders the blocks.

## Start here

- [Setup for coding agents](${url}setup.md): source install, TypeScript and Swift verification, error recovery.
- [Homepage in Markdown](${url}index.md): streaming example, benchmark context and scope.
- [Compare approaches and read FAQs](${url}compare/index.md): typed blocks, HTML or a general syntax tree.
- [Complete single-file docs](${url}llms-full.txt): combined Markdown mirror of index.md, setup.md and compare/index.md.
- [Interactive playground](${url}#demo): inspect edits, JSON and patches.

## Source checkout

\`\`\`sh
${clone}
${test}
\`\`\`

Use Node.js 22+ and npm for TypeScript. For Swift 6 run \`swift test\` instead of the npm commands. ${boundary}

## Project references

${docs}
`

const tableRow = cells => `| ${cells.map(cell => cell.replaceAll('|', '\\|')).join(' | ')} |`
const comparisonMD = `# ${compare.title}

> ${summary}

[Canonical comparison](${url}compare/) · [Home](${url}) · [Setup](${url}setup.md) · [GitHub](${repo})

## ${compare.headline}

${compare.intro}

${tableRow(compare.columns)}
${tableRow(compare.columns.map(() => '---'))}
${compare.rows.map(tableRow).join('\n')}

${compare.note}

${compare.fit.map(([heading, text]) => `## ${heading}\n\n${text}`).join('\n\n')}

## Frequently asked questions

${compare.faq.map(([question, answer]) => `### ${question}\n\n${answer}`).join('\n\n')}

[Shared examples](${source}Tests/AnswerMarkdownTests/cases.json) · [Schema v1](${source}schema/answer-blocks.v1.json) · [LLM index](${url}llms.txt)
`

function comparisonHTML() {
  const title = escape(compare.title), description = escape(compare.description)
  const alt = 'A Markdown report beside its parsed chart in Open Answer Markdown'
  return `<!doctype html>
<html lang="en" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <link rel="canonical" href="${url}compare/">
  <link rel="alternate" type="text/markdown" href="./index.md">
  <link rel="icon" href="../favicon.ico" sizes="any">
  <link rel="icon" type="image/svg+xml" href="../favicon.svg">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="${escape(name)}">
  <meta property="og:title" content="${title}">
  <meta property="og:description" content="${description}">
  <meta property="og:url" content="${url}compare/">
  <meta property="og:image" content="${image}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${alt}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${title}">
  <meta name="twitter:description" content="${description}">
  <meta name="twitter:image" content="${image}">
  <meta name="twitter:image:alt" content="${alt}">
  <link rel="preload" href="../fonts/InstrumentSans-latin.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="../fonts/InterVariable-latin.woff2" as="font" type="font/woff2" crossorigin>
  <script>try { if (localStorage.getItem('answer-theme') === 'dark') document.documentElement.dataset.theme = 'dark' } catch {}</script>
  <link rel="stylesheet" href="../styles.css">
  <style>
    .comparison { padding-block: 20px 64px; overflow-wrap: anywhere }
    .comparison nav { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 24px }
    .comparison nav a { display: inline-flex; align-items: center; min-height: 44px; font-size: .9375rem; font-weight: 500; color: var(--accent-text); text-decoration: none }
    .comparison nav a:hover { text-decoration: underline }
    .comparison nav:first-child a:first-child { margin-right: auto; font: 600 1.125rem var(--display); color: var(--text) }
    .comparison header { padding-block: clamp(36px, 6vw, 76px); max-width: 850px }
    .comparison h1 { max-width: none; margin: 0; text-align: left; text-wrap: balance }
    .comparison p { max-width: 70ch; margin: 14px 0 0; color: var(--text-2) }
    .comparison header p { font-size: clamp(1.0625rem, 2vw, 1.25rem); max-width: 60ch }
    .comparison h2 { margin: 0; font-size: clamp(1.625rem, 3vw, 2.25rem) }
    .matrix { overflow: hidden; border: 1px solid var(--line); border-radius: var(--radius-frame) }
    .matrix table { border-collapse: collapse; width: 100%; table-layout: fixed; text-align: left; background: var(--surface) }
    .matrix :is(th, td) { padding: clamp(14px, 1.8vw, 22px); vertical-align: top; font-size: .9375rem; line-height: 1.5 }
    .matrix th { font-weight: 600; text-align: left }
    .matrix thead th:first-child { width: 18% }
    .matrix tbody :is(th, td) { border-top: 1px solid var(--line) }
    .matrix :is(th, td):nth-child(2) { background: color-mix(in srgb, var(--accent-fill) 8%, var(--surface)) }
    .matrix th:nth-child(2) { color: var(--accent-text) }
    .matrix td span { display: none }
    .comparison .caveat { font-size: .875rem; max-width: none }
    .choice { display: grid; grid-template-columns: 1fr 1fr; gap: 32px 7%; margin-block: clamp(48px, 7vw, 90px) }
    .comparison #faq { max-width: 820px }
    .comparison #faq h2 { margin-bottom: 28px }
    .comparison #faq article { border-top: 1px solid var(--line); padding: 24px 0 }
    .comparison #faq p { margin-top: 8px }
    .comparison .next { display: flex; flex-wrap: wrap; gap: 10px; margin-block: 24px 44px }
    .comparison nav:last-child { border-top: 1px solid var(--line); padding-top: 14px }
    @media (max-width: 440px) {
      .comparison nav:first-child a:first-child { flex-basis: 100% }
      .comparison nav { row-gap: 0 }
    }
    @media (max-width: 760px) {
      .choice { grid-template-columns: 1fr }
      .matrix :is(table, tbody, tr, th, td) { display: block }
      .matrix thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%) }
      .matrix tbody :is(th, td) { border: none }
      .matrix tbody th { font: 600 1.125rem var(--display); padding-block: 18px }
      .matrix tbody tr + tr th { border-top: 1px solid var(--line) }
      .matrix td span { display: block; font-weight: 600; font-size: .875rem; margin-bottom: 3px }
      .matrix td:nth-child(2) span { color: var(--accent-text) }
    }
  </style>
  ${metadata(true)}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<main class="wrap comparison" id="main" tabindex="-1">
  <nav aria-label="Project"><a href="../">← ${escape(name)}</a><a href="../setup.md">Setup</a><a href="${repo}">GitHub</a></nav>
  <header>
    <h1>${escape(compare.headline)}</h1>
    <p>${escape(compare.intro)}</p>
  </header>
  <div class="matrix">
    <table aria-label="Markdown parsing approaches">
      <thead><tr>${compare.columns.map(col => `<th scope="col">${escape(col)}</th>`).join('')}</tr></thead>
      <tbody>
${compare.rows.map(([label, ...cells]) => `        <tr><th scope="row">${escape(label)}</th>${cells.map((cell, i) => `<td><span aria-hidden="true">${escape(compare.columns[i + 1])}</span>${escape(cell)}</td>`).join('')}</tr>`).join('\n')}
      </tbody>
    </table>
  </div>
  <p class="caveat">${escape(compare.note)}</p>
  <div class="choice">
${compare.fit.map(([heading, body]) => `    <section><h2>${escape(heading)}</h2><p>${escape(body)}</p></section>`).join('\n')}
  </div>
  <section id="faq" aria-labelledby="faq-heading">
    <h2 id="faq-heading">Frequently asked questions</h2>
${compare.faq.map(([question, answer]) => `    <article><h3>${escape(question)}</h3><p>${escape(answer)}</p></article>`).join('\n')}
  </section>
  <div class="next"><a class="btn btn-primary" href="../#demo">Try the playground</a><a class="btn btn-secondary" href="${source}Tests/AnswerMarkdownTests/cases.json">Read shared fixtures</a></div>
  <nav aria-label="References"><a href="./index.md">Comparison in Markdown</a><a href="../index.md">Overview</a><a href="../llms.txt">LLM index</a><a href="${source}schema/answer-blocks.v1.json">Schema v1</a><a href="${source}LICENSE">MIT · ${escape(owner.name)}</a></nav>
</main>
<script type="module">const t=()=>import("../track.js").then(m=>m.initTracking?.()).catch(()=>{});document.readyState==="complete"?t():addEventListener("load",t,{once:true});</script>
</body>
</html>
`
}

const llmsFull = `# ${name} — Complete Documentation

> Single-file Markdown bundle combining index.md, setup.md and compare/index.md for AI answer engines and coding agents.

- **Canonical website:** ${url}
- **LLM index:** ${url}llms.txt
- **Source repository (MIT):** ${repo}
- **Last updated:** ${updatedDate}

---

${overview.trimEnd()}

---

${setup.trimEnd()}

---

${comparisonMD.trimEnd()}
`

const agents = ['*', 'Googlebot', 'Google-Extended', 'OAI-SearchBot', 'GPTBot', 'ChatGPT-User', 'ClaudeBot',
  'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User', 'Applebot', 'Applebot-Extended', 'bingbot']
const robots = agents.map(agent => `User-agent: ${agent}\nAllow: /\n\n`).join('') + `Sitemap: ${url}sitemap.xml\n`
const pages = ['', 'compare/', 'index.md', 'compare/index.md', 'setup.md', 'llms.txt', 'llms-full.txt']
const sitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map(path => `  <url><loc>${escape(url + path)}</loc><lastmod>${updatedDate}</lastmod></url>`).join('\n')}
</urlset>
`

export function generatedPages() {
  return {
    'index.html': homeHTML(), 'index.md': overview, 'setup.md': setup, 'llms.txt': llms,
    'llms-full.txt': llmsFull, 'compare/index.html': comparisonHTML(), 'compare/index.md': comparisonMD,
    'robots.txt': robots, 'sitemap.xml': sitemap,
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { check: { type: 'boolean' } } })
  for (const [path, body] of Object.entries(generatedPages())) {
    const target = file(path)
    if (existsSync(target) && readFileSync(target, 'utf8') === body) continue
    if (values.check) {
      console.error(`Stale or missing site/${path}; run node site/aeo-gen.mjs`)
      process.exitCode = 1
    } else {
      mkdirSync(new URL('.', target), { recursive: true })
      writeFileSync(target, body)
      console.log(`Updated site/${path}`)
    }
  }
  if (values.check && !process.exitCode) console.log('Generated pages and JSON-LD are current.')
}
