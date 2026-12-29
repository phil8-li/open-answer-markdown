// The live parts of the page: the hero and the demo. The parser is the shipped build in ./dist/.
// The parser returns data only. The views below belong to this page.
import { createAnswerDocument } from './dist/index.js'

const $ = selector => document.querySelector(selector)
const FENCE = '```'

const heroChunks = [
  '[the setup guide](https://phil8-li.github.io/open-answer-markdown/setup.md',
  ')',
]

const samples = {
  link: {
    at: 3,
    chunks: ['Read [the set', 'up guide](https://phil8-li', '.github.io/open-answer-markdown/', 'setup.md) before', ' you **st', 'art**.'],
    note: ({ block }) => block.runs.some(run => run.link)
      ? 'The address is complete, so these words are now a link.'
      : 'The address is not complete, so the words show without a link.',
  },
  table: {
    at: 4,
    chunks: ['| Day | Rain |\n', '| --- | --- |\n', '| Monday | 3 m', 'm |\n| Tuesday | 0 mm |\n', '| Wednesday | 12', ' mm |\n'],
    note: ({ settled }) => settled ? 'The table is final.' : 'New rows join the same table. Its key does not change.',
  },
  chart: {
    at: 4,
    chunks: [
      `${FENCE}chart\n{"kind":"bar","title":"Visits per day",\n`, '"labels":["Mon","Tue","Wed","Thu"],\n',
      '"series":[{"label":"Visits",', '"values":[42,65,', '51,78]}]}\n', FENCE,
    ],
    note: ({ settled, block }) => settled ? 'The chart is final. New text cannot change it.'
      : block.type === 'chart' ? 'The data is complete. The key is the same and the type is now chart.'
        : 'The data is not complete, so the type is still code. This page draws the numbers it can read.',
  },
  code: {
    at: 3,
    chunks: ['Print the total:\n\n', `${FENCE}js\nconst loans = [310, 4`, '80, 390]\nlet total = 0\n', 'for (const n of loans) ', 'total += n\nconsole.log(total)\n', FENCE],
    note: ({ settled, block }) => settled || block.type !== 'code' ? 'Every block is final.'
      : 'The closing fence has not arrived. The code already shows as a code block.',
  },
}

/* ---------- Views ---------- */
function el(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text != null) node.textContent = text
  return node
}
const letters = runs => (runs ?? []).flatMap(run => {
  const style = [run.bold, run.italic, run.code, run.href].join()
  return Array.from(run.text, char => char + style)
})
function shared(before, after) {
  let n = 0
  while (n < before.length && before[n] === after[n]) n++
  return n
}
/** Draw inline runs. Whatever differs from the runs before is marked as new. */
function inline(target, runs, before) {
  let left = shared(letters(before), letters(runs))
  for (const run of runs) {
    const chars = Array.from(run.text)
    const old = chars.splice(0, left)
    left -= old.length
    const web = run.link && /^https:\/\//i.test(run.href)
    const part = el(web ? 'a' : run.bold ? 'strong' : run.italic ? 'em' : run.code ? 'code' : 'span')
    if (web) part.href = run.href
    part.append(old.join(''))
    if (chars.length) part.append(el('span', 'fresh', chars.join('')))
    target.append(part)
  }
  return target
}
/** The numbers that have arrived so far. The parser keeps an unfinished chart as code. */
function readChart(block) {
  if (block?.type === 'chart') return { title: block.title, labels: block.labels, values: block.series[0].values }
  if (block?.type !== 'code' || block.lang !== 'chart') return null
  const title = block.text.match(/"title":"([^"]*)"/)?.[1]
  const labels = block.text.match(/"labels":(\[[^\]]*\])/)?.[1]
  if (!title || !labels) return null
  const values = block.text.match(/"values":\[([\d,.]*)/)?.[1] ?? ''
  return { title, labels: JSON.parse(labels), values: values.split(',').slice(0, -1).map(Number) }
}
function chart(data, before) {
  const figure = el('figure', 'plot')
  const known = shared(before?.values ?? [], data.values)
  const top = 10 ** Math.ceil(Math.log10(Math.max(10, ...data.values)))
  const list = el('ol')
  data.labels.forEach((label, i) => {
    const value = data.values[i]
    const item = el('li', value == null ? 'waiting' : i >= known ? 'new-bar' : '')
    item.style.setProperty('--v', (value ?? 0) / top)
    item.append(el('i'), el('b', '', value ?? ''), el('span', '', label))
    list.append(item)
  })
  figure.append(el('figcaption', '', data.title), list)
  return figure
}
function draw({ block }, before) {
  const old = before?.block
  if (block.type === 'heading') return inline(el('p', 'title'), block.runs, old?.runs)
  if (block.type === 'p') return inline(el('p'), block.runs, old?.runs)
  const data = readChart(block)
  if (data) return chart(data, readChart(old))
  if (block.type === 'code') {
    const same = shared(old?.text ?? '', block.text)
    const pre = el('pre')
    pre.append(block.text.slice(0, same), el('span', 'fresh', block.text.slice(same)))
    return pre
  }
  if (block.type === 'table') {
    const table = el('table')
    const row = (cells, tag, was) => {
      const tr = el('tr')
      cells.forEach((cell, i) => tr.append(inline(el(tag), cell, was?.[i])))
      return tr
    }
    const head = el('thead'), body = el('tbody')
    head.append(row(block.header, 'th', old?.header))
    block.rows.forEach((cells, i) => body.append(row(cells, 'td', old?.rows?.[i])))
    table.append(head, body)
    return table
  }
  return el('pre', '', JSON.stringify(block))
}
function show(target, nodes, before = []) {
  target.replaceChildren(...nodes.map(node => draw(node, before.find(old => old.key === node.key))))
}

/** Read the first n chunks through one document. Returns the last two states, so a view can mark what is new. */
function read(chunks, n, finalize = true) {
  const answer = createAnswerDocument()
  let before = []
  chunks.slice(0, n).forEach((chunk, i) => {
    if (i === n - 1) before = answer.snapshot().nodes
    answer.append(chunk)
  })
  if (finalize && n === chunks.length) answer.finish()
  return { before, nodes: answer.snapshot().nodes, held: answer.stats().held }
}

/* ---------- Hero ---------- */
function hero() {
  const galley = $('#hero-galley'), paren = $('#hero-paren'), output = $('#hero-output')
  const button = $('#hero-run'), status = $('#hero-status')
  let n = 1

  const paint = () => {
    const { nodes } = read(heroChunks, n, false)
    const run = nodes[0]?.block.runs[0]
    const isLink = Boolean(run?.link && /^https:\/\//i.test(run.href))
    paren.textContent = n === heroChunks.length ? heroChunks[1] : ''
    galley.classList.toggle('is-closed', isLink)
    const node = el(isLink ? 'a' : 'span', '', run?.text ?? '')
    if (isLink) node.href = run.href
    output.replaceChildren(node)
    status.textContent = isLink ? '2 of 2 chunks · working link' : '1 of 2 chunks · plain text'
    button.textContent = n === heroChunks.length ? 'Start again' : 'Add the next chunk'
  }
  button.onclick = () => {
    n = n === heroChunks.length ? 1 : n + 1
    paint()
  }
  paint()
  button.disabled = false
}

/* ---------- Demo ---------- */
function demo() {
  const range = $('#demo-range'), source = $('#demo-source'), sheet = $('#demo-sheet'), copy = $('#demo-copy')
  const tabs = $('[data-tabs]')
  let sample
  const paint = () => {
    const n = +range.value, { chunks } = sample
    const { nodes, before, held } = read(chunks, n)
    source.replaceChildren(chunks.slice(0, n - 1).join(''), el('span', 'newest', chunks[n - 1]))
    show(sheet, nodes, before)
    const last = nodes.at(-1)
    $('#demo-key').textContent = last?.key ?? 'none yet'
    $('#demo-type').textContent = last?.block.type ?? 'not known'
    $('#demo-final').textContent = last?.settled ? 'yes' : 'no'
    $('#demo-count').textContent = `Chunk ${n} of ${chunks.length}`
    range.setAttribute('aria-valuetext', `Chunk ${n} of ${chunks.length}`)
    range.style.setProperty('--p', (n - 1) / (chunks.length - 1))
    $('#demo-status').textContent = last ? sample.note(last)
      : `${held} characters wait. This line can still be a paragraph or a table.`
  }
  const choose = name => {
    sample = samples[name]
    range.max = sample.chunks.length
    range.value = sample.at
    copy.dataset.copy = sample.chunks.join('')
    paint()
  }
  range.oninput = () => { sheet.classList.add('is-live'); paint() }
  tabs.addEventListener('tabs:change', event => { sheet.classList.add('is-live'); choose(event.detail.value) })
  choose('table')
  range.disabled = false
  copy.disabled = false
  for (const button of tabs.querySelectorAll('button[data-value]')) button.disabled = false
}

export function init() {
  hero()
  demo()
}
