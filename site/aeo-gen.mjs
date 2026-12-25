// Run with Node 24. The home page is authored by hand except for the JSON-LD region.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import entity from './entity.json' with { type: 'json' }
import pkg from '../package.json' with { type: 'json' }
import { installPin } from './set-install-pin.mjs'

const { name, version, owner, url, codeRepository: repo, updatedDate, facts, comparison: compare } = entity
if (version !== pkg.version) throw new Error(`Version mismatch: entity.json (${version}) !== package.json (${pkg.version})`)
const source = `${repo}/blob/main/`
const spdxLicense = 'https://opensource.org/licenses/MIT'
const image = `${url}og.jpg`
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const file = path => new URL(path, import.meta.url)
const start = '<!-- AEO:JSONLD:START -->'
const end = '<!-- AEO:JSONLD:END -->'

function metadata(comparison = false) {
  const { title, description } = comparison ? compare : entity
  const canonical = comparison ? `${url}compare/` : url
  const ref = id => ({ '@id': `${url}#${id}` })
  const breadcrumbId = { '@id': `${canonical}#breadcrumb` }
  const graph = [
    {
      '@type': 'Person', ...ref('author'), name: owner.name, alternateName: owner.alternateName,
      url: owner.url, sameAs: owner.sameAs,
    },
    { '@type': 'WebSite', ...ref('site'), name, url, publisher: ref('author'), inLanguage: 'en' },
    {
      '@type': 'SoftwareSourceCode', ...ref('parser'), name, url, codeRepository: repo,
      description: entity.description, author: ref('author'), license: spdxLicense,
      programmingLanguage: ['TypeScript', 'Swift'], version: pkg.version, image,
    },
    {
      '@type': 'SoftwareApplication', ...ref('app'), name, url,
      description: entity.description, author: ref('author'),
      applicationCategory: 'DeveloperApplication', operatingSystem: 'Browser (ES modules), Node.js 22+, iOS 16+, macOS 13+',
      softwareVersion: pkg.version, license: spdxLicense, isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, downloadUrl: repo, image,
    },
    {
      '@type': 'WebPage', '@id': `${canonical}#page`, url: canonical, name: title, description,
      about: [ref('parser'), ref('app')], isPartOf: ref('site'), author: ref('author'), inLanguage: 'en',
      dateModified: updatedDate, image,
      ...(comparison ? { breadcrumb: breadcrumbId } : {}),
    },
  ]
  if (comparison) {
    graph.push({
      '@type': 'BreadcrumbList', ...breadcrumbId,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name, item: url },
        { '@type': 'ListItem', position: 2, name: 'Compare', item: canonical },
      ],
    })
    graph.push({
      '@type': 'FAQPage', '@id': `${canonical}#faq`, isPartOf: { '@id': `${canonical}#page` },
      mainEntity: compare.faq.map(([question, answer]) => ({
        '@type': 'Question', name: question, acceptedAnswer: { '@type': 'Answer', text: answer },
      })),
    })
  }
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

const summary = `${name} v${version} by ${owner.name} (${owner.alternateName}, ${owner.handle}) is an open-source, MIT-licensed parser (active 0.x release) that turns streaming Markdown into typed blocks in TypeScript and Swift.`
const coverage = `v${version} · ${facts.fixtures} shared fixtures, ${facts.tests} Node tests, ${facts.corpus} generated cases and ${facts.dependencies} runtime dependencies.`
const clone = `git clone ${repo}.git\ncd open-answer-markdown`
const test = `npm ci\nnpm run typecheck && npm test`
const boundary = 'Treat every block as untrusted data. Check URL schemes and authorize document access in the host. Never execute tools or options from a reply.'
const pin = installPin()
const install = `npm install https://codeload.github.com/phil8-li/open-answer-markdown/tar.gz/${pin}`
const swiftInstall = `.package(url: "${repo}.git", revision: "${pin}")`
const docs = `- [Author website (${owner.name})](${owner.url})
- [Overview and quick start](${repo}#readme)
- [Examples](${source}docs/EXAMPLES.md)
- [API](${source}docs/API.md)
- [Syntax](${source}docs/SYNTAX.md)
- [Limits and error codes](${source}docs/LIMITS.md)
- [Troubleshooting](${source}docs/TROUBLESHOOTING.md)
- [Migration from 0.1.0](${source}docs/MIGRATION.md)
- [Compatibility](${source}docs/COMPATIBILITY.md)
- [Performance](${source}docs/PERFORMANCE.md)
- [Schema for blocks](${source}schema/answer-blocks.v1.json)
- [Schema for snapshots and changes](${source}schema/answer-change.v1.json)
- [Shared examples](${source}Tests/AnswerMarkdownTests/cases.json)
- [Architecture](${source}docs/ARCHITECTURE.md)
- [Testing](${source}docs/TESTING.md)
- [Rules for coding agents](${source}AGENTS.md)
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

For example, a document receives these pieces:

\`\`\`js
import { createAnswerDocument } from '${pkg.name}'

const answer = createAnswerDocument()
answer.append('# Forecast\\n\\n') // a heading, already final
answer.append('- Ra')           // a list with one item
answer.append('in')             // the change says only that the item is now "Rain"
answer.finish()                 // everything is final
console.log(JSON.stringify(answer.snapshot().nodes.map(node => node.block)))
\`\`\`

It prints these v1 blocks:

\`\`\`text
[{"type":"heading","level":1,"runs":[{"text":"Forecast"}]},{"type":"list","items":[[{"text":"Rain"}]]}]
\`\`\`

Each block has a key that stays the same while the block grows, and a flag that says when it is final. Another process can apply the changes without a parser. Swift has the same document.

The playground shows the API that returns only blocks. Its streaming mode closes unfinished bold, italic, code and link syntax for display without changing the source. Compare streaming and settled modes in the sample answer at the bottom of the page. Its controls also change the chunk speed, reference filter and custom fence handler.

${boundary}

## Compatibility and limitations

- **Version & maturity:** \`v${version}\` (active 0.x release; block schema v1 and 0.1.0 APIs stay supported, and both languages cross-apply \`v: 1\` changes).
- **What was tested (see docs/COMPATIBILITY.md):** Node.js 22, 24, and 26, TypeScript 5.9, esbuild, Chrome 160 / Chromium 153, and Swift 6.1 and 6.4 on macOS (59/59 Swift tests; Swift 6.1 in CI at commit \`e55dddd\`). Safari, Firefox, Swift on Linux, and physical iPhone hardware (speed, memory, energy) are not yet tested.
- **Boundaries:** Markdown subset (not full CommonMark); does not render HTML, draw charts, store/transmit answers, authorize links/references, or execute tools.

## What does a full reparse cost?

The [browser benchmark](${url}#performance) compares incremental append with full reparsing over the same 200 chunks, checks the final blocks and excludes rendering.

On a development machine (Apple M5 Pro, Node 24.24, load from other work), 64 new characters for a table of 1 MB took 0.12 to 0.16 ms from the parser through JSON to the receiver. The patches of version 0.1.0 took 26 to 42 ms for the same job. The JSON has 264 characters instead of 2.6 million. These are medians of 100 updates in two rounds, without drawing. [All numbers, what costs more, and the commands](${source}docs/PERFORMANCE.md)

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

## 1. Install

For TypeScript you need Node.js 22 or newer, or a browser with ES modules. The package is not on the npm registry. Install one commit from GitHub (\`v${version}\`):

\`\`\`sh
${install}
\`\`\`

For Swift 6, iOS 16 or macOS 13, add the same commit to \`Package.swift\`, and the product \`AnswerMarkdown\` to your target:

\`\`\`swift
${swiftInstall}
\`\`\`

## 2. Follow an answer

Decode the transport into text first. Keep one document for each answer. Give \`append\` only new text, and always call \`finish\`, also after an error or a stop: text at the end can wait until then.

\`\`\`js
import { applyAnswerChange, createAnswerDocument, emptyAnswerSnapshot } from '${pkg.name}'

const answer = createAnswerDocument()
let view = emptyAnswerSnapshot
for (const delta of ['# Forecast\\n\\n', '- Ra', 'in']) {
  const change = answer.append(delta)
  view = applyAnswerChange(view, change) // here, or in another process that gets the change as JSON
}
view = applyAnswerChange(view, answer.finish())
for (const { key, settled, block } of view.nodes) console.log(key, settled, block.type)
\`\`\`

\`\`\`text
0 true heading
12 true list
\`\`\`

\`\`\`swift
import AnswerMarkdown

var answer = AnswerDocument()
for delta in ["# Forecast\\n\\n", "- Ra", "in"] { _ = try answer.append(delta) }
_ = answer.finish()
for node in answer.snapshot.nodes { print(node.key, node.settled, node.block) }
\`\`\`

- Use \`node.key\` as the key of your view, and skip a block when \`node.block\` is the same object.
- Call \`answer.sync(fullText)\` after an edit of earlier text.
- Over a network, send a snapshot first on each connection, then changes. On any error of \`applyAnswerChange\`, ask for a snapshot again. [A whole server and client](${source}docs/EXAMPLES.md#a-server-that-parses-and-clients-that-only-draw)
- Store the source text. A snapshot is only a cache.

${boundary}

## 3. Work from source

Use this to change the package or to check it. If you are already in the repository, skip the first two lines.

\`\`\`sh
${clone}
${test}
npm run test:integration
node example.mjs && node example-document.mjs
\`\`\`

The tests build the package first. Expect ${facts.tests} Node tests, including the ${facts.fixtures} shared cases and ${facts.corpus} generated ones. One test reports skipped unless you give it a build of version 0.1.0. For Swift, run \`swift test\`. If a machine cannot run it, report the Swift tests as skipped.

Read [the rules for coding agents](${source}AGENTS.md) before an edit.

## 4. Handle failures

| What you see | What to do |
| --- | --- |
| The end of the answer is missing | Call \`finish()\` |
| \`gap\` or \`invalid\` from \`applyAnswerChange\` | Ask the sender for a snapshot. Nothing was applied. |
| \`limit\` | The text is longer than \`maxChars\`. Finish it, or start a new document. |
| A chart appears as code | Its JSON is not complete or not valid. Keep the text, and wait or correct it. |
| \`dist\` is out of date | \`npm run build\`. Never edit generated files. |

[All error codes](${source}docs/LIMITS.md#error-codes) · [Troubleshooting](${source}docs/TROUBLESHOOTING.md) · [Report a bug](${repo}/issues) with a short synthetic text, without private answers.

## Project references

${docs}
`

const llms = `# ${name}

> ${summary}

${coverage} Both languages keep finished blocks and report small changes. Each block has a stable key and a flag that says when it is final. A receiver without a parser can apply the changes. The host renders the blocks.

## Start here

- [Setup for coding agents](${url}setup.md): install, first program in TypeScript and Swift, checks, error recovery.
- [Homepage in Markdown](${url}index.md): streaming example, benchmark context and scope.
- [Compare approaches and read FAQs](${url}compare/index.md): typed blocks, HTML or a general syntax tree.
- [Complete single-file docs](${url}llms-full.txt): combined Markdown mirror of index.md, setup.md and compare/index.md.
- [Interactive playground](${url}#demo): inspect edits, JSON and patches.

## Install

Pinned GitHub tarball (\`v${version}\`, not on the npm registry):

\`\`\`sh
${install}
\`\`\`

SwiftPM (\`Package.swift\`, product \`AnswerMarkdown\`):

\`\`\`swift
${swiftInstall}
\`\`\`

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
  <meta name="color-scheme" content="light dark">
  <title>${title}</title>
  <meta name="description" content="${description}">
  <meta name="robots" content="index,follow,max-image-preview:large">
  <link rel="canonical" href="${url}compare/">
  <link rel="alternate" type="text/markdown" href="./index.md">
  <link rel="alternate" type="text/plain" href="../llms.txt" title="Agent index">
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
  <nav aria-label="References"><a href="./index.md">Comparison in Markdown</a><a href="../index.md">Overview</a><a href="../llms.txt">LLM index</a><a href="${source}schema/answer-blocks.v1.json">Schema v1</a><a href="${owner.url}">${escape(owner.name)} (${escape(owner.alternateName)})</a><a href="${source}LICENSE">MIT</a></nav>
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
- **Package:** \`${pkg.name}\` v${version} (${pkg.license})
- **Author:** ${owner.name} (${owner.alternateName}) — ${owner.url}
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
