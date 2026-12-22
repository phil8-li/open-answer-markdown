import {
  ANSWER_BLOCK_SCHEMA_VERSION, applyAnswerBlockPatches, createAnswerMarkdownStream,
  parseAnswerChart, parseAnswerMarkdown, validateAnswerBlocks,
} from './dist/index.js'

const $ = selector => document.querySelector(selector)
const fence = (tag, body) => '```' + tag + '\n' + body + '\n```'
const chart = fence('chart', `{"title":"Monthly loans", "kind":"area",
 "labels":["Jan","Feb","Mar","Apr","May","Jun"],
 "series":[{"label":"Books",
 "values":[310,480,390,670,580,860]}]}`)
const headline = '# Library report\n\n'
const preview = headline + 'Loans reached **860** in June.\n\n' + chart
const kpis = fence('insights', 'June loans :: 860\nMay loans :: 580\nChange :: +280')
const refs = fence('context', 'doc-loans\nperson-editor')
const thought = fence('thought', 'Compare June with May.')
const customFences = { thought: body => ({ type: 'quote', runs: [{ text: body }] }) }
const acceptReference = id => id === 'doc-loans'
const examples = [
  {
    text: '# Café 書店 · Report\n\nJune: **860 loans** at *São Paulo*. Check `loans.csv` and [the guide](https://github.com/phil8-li/open-answer-markdown).\n\n' + chart,
    hint: $('#hint').textContent,
  },
  {
    text: headline + kpis + '\n\n' + fence('options', 'Compare months :: Compare May with June\nCheck June :: Show June totals'),
    hint: 'Choose an option to inspect its prompt. The host shows the text without sending or executing it.',
  },
  {
    text: headline + fence('tools', 'Read :: loans.csv\nGroup :: month') + '\n\n' + refs,
    hint: 'Tool runs are descriptions only. This host accepts only doc-loans in context blocks. It never resolves an ID.',
    options: { acceptReference },
  },
  {
    text: headline + thought + '\n\nJune had **280 more loans** than May.',
    hint: 'This host converts a closed thought fence to a quote. Scrub back past the closing fence to see the code fallback.',
    options: { customFences },
  },
]

function el(tag, text, style) {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (style) node.className = style
  return node
}
function plot(block, id) {
  // The bundled examples use one nonnegative area series. Preserve other shapes as data.
  const data = parseAnswerChart(JSON.stringify(block))
  if (!data || data.kind !== 'area' || data.series.length !== 1) return el('pre', JSON.stringify(block))
  const { label, values } = data.series[0]
  const fig = el('figure')
  fig.append(el('figcaption', data.title))
  const svg = (name, attrs) => {
    const item = document.createElementNS('http://www.w3.org/2000/svg', name)
    for (const [key, value] of Object.entries(attrs)) item.setAttribute(key, value)
    return item
  }
  const graph = svg('svg', { viewBox: '0 0 480 112', role: 'img', preserveAspectRatio: 'none',
    'aria-label': label + ': ' + data.labels.map((month, i) => `${month} ${values[i]}`).join(', ') })
  const grad = svg('linearGradient', { id, x2: '0', y2: '1' })
  for (const [offset, opacity] of [[0, 0.32], [1, 0.02]]) {
    grad.append(svg('stop', { offset, 'stop-color': 'currentColor', 'stop-opacity': opacity }))
  }
  graph.append(grad)
  for (const y of [12, 44, 76, 108]) graph.append(svg('path', { d: `M10 ${y}h460`, stroke: 'var(--line)', 'stroke-dasharray': '4 4' }))
  const max = Math.max(1, ...values)
  const points = values.map((n, i) => [10 + i * 460 / (values.length - 1), 108 - n / max * 96])
  const line = 'M' + points.join(' L')
  graph.append(svg('path', { d: line + ' V108 H10 Z', fill: `url(#${id})` }),
    svg('path', { d: line, stroke: 'currentColor', 'stroke-width': 3, fill: 'none', 'stroke-linejoin': 'round' }))
  const labels = el('div', null, 'months')
  points.forEach(([cx, cy], i) => {
    const dot = svg('circle', { cx, cy, r: 4, fill: 'var(--surface)', stroke: 'currentColor', 'stroke-width': 2.5 })
    const title = svg('title', {})
    title.textContent = `${data.labels[i]}: ${values[i]}`
    dot.append(title)
    graph.append(dot)
    labels.append(el('span', data.labels[i]))
  })
  fig.append(graph, labels)
  return fig
}
function render(target, blocks, id) {
  const validation = validateAnswerBlocks(blocks)
  target.replaceChildren()
  if (!validation.valid) {
    target.append(el('pre', JSON.stringify(validation.errors, null, 2)))
    return false
  }
  for (const [index, block] of blocks.entries()) {
    if (block.runs) {
      const row = el(block.type === 'quote' ? 'blockquote' : 'div', null, block.type)
      for (const run of block.runs) {
        const tag = run.bold ? 'strong' : run.italic ? 'em' : run.code ? 'code' : 'span'
        const part = el(tag, run.text)
        if (run.link && /^https:\/\//i.test(run.href)) {
          const link = el('a')
          link.href = run.href
          link.append(part)
          row.append(link)
        } else row.append(part)
      }
      target.append(row)
    } else if (block.type === 'chart') target.append(plot(block, id + index))
    else if (block.type === 'insights') {
      const list = el('dl', null, 'kpis')
      for (const item of block.items) {
        const entry = el('div')
        entry.append(el('dt', item.label), el('dd', item.value))
        list.append(entry)
      }
      target.append(list)
    } else if (block.type === 'options') {
      const choices = el('div', null, 'choices')
      const result = el('output')
      for (const option of block.options) {
        const btn = el('button', option.label, 'btn btn-secondary')
        btn.onclick = () => { result.textContent = 'Prompt: ' + option.prompt }
        choices.append(btn)
      }
      target.append(choices, result)
    } else if (block.type === 'tools') {
      for (const item of block.items) target.append(el('code', [item.tool, item.target].filter(Boolean).join(' → ')))
    } else if (block.type === 'context') target.append(el('div', 'Refs: ' + block.refs.join(' · '), 'refs'))
    else target.append(el('pre', block.type === 'code' ? block.text : JSON.stringify(block)))
  }
  return true
}
function showSource(target, text) {
  target.replaceChildren()
  for (const line of text.split('\n')) {
    const row = el('span')
    for (const token of line.split(/(#[^\n]+|```\w*|"[^"]*"(?=\s*:)|\*\*[^*]+\*\*)/g)) {
      row.append(el(/^(#|```|"|\*\*)/.test(token) ? 'b' : 'span', token))
    }
    target.append(row)
  }
}
const utf8 = new TextEncoder()
const bytes = value => utf8.encode(value).length
function withRange(block, text) {
  const { startOffset, endOffset } = block.range
  return { ...block, utf16: block.range, utf8: {
    startByte: bytes(text.slice(0, startOffset)), endByte: bytes(text.slice(0, endOffset)),
  } }
}
function count(n, noun) {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}
function player(root, presets) {
  const lab = root.id === 'lab'
  const local = sel => root.querySelector(sel)
  const slider = local('input[type=range]')
  const play = local('.play')
  const source = local('.source')
  const result = local('.rendered')
  const panel = local('#panel')
  let stream, chunks, log, blocks, text, timer, changed
  function inspect() {
    if (!lab) return
    const tab = panel.getAttribute('aria-labelledby')
    result.hidden = tab !== 'view'
    $('#offsets').hidden = tab !== 'ast'
    const code = local('#panel pre')
    code.hidden = tab === 'view'
    if (tab === 'ast') {
      const data = $('#ranges').checked ? blocks.map(b => withRange(b, text)) : blocks
      code.textContent = JSON.stringify(data, null, 2)
    } else if (tab === 'diff') code.textContent = log.join('\n')
    if (tab === 'diff' || (timer && tab === 'view')) panel.scrollTop = panel.scrollHeight
  }
  function update(n) {
    slider.value = n
    text = chunks.slice(0, n).join('')
    const { patches } = stream.diff(text)
    applyAnswerBlockPatches(blocks, patches)
    const stats = stream.stats()
    const valid = render(result, blocks, root.id)
    local('.badge').textContent = `schema v${ANSWER_BLOCK_SCHEMA_VERSION} · ${valid ? 'valid' : 'invalid'}`
    local('.transport output').textContent = `${n} / ${chunks.length}`
    showSource(source, text)
    source.scrollTop = timer ? source.scrollHeight : 0
    if (lab) {
      for (const { op, index, block } of patches) log.push(`${stats.chunks}  ${op} [${index}]  ${block?.type ?? ''}`)
      if (log.length > 500) log.splice(0, log.length - 500)
      $('#stats').textContent = `${count(blocks.length, 'block')} · ${stats.settledBlocks} cached · ${count(stats.invalidations, 'invalidation')}`
      $('#size').textContent = `${bytes(text)} bytes`
      $('#edit').disabled = n < 1
      inspect()
    }
  }
  function pause() {
    clearInterval(timer)
    timer = null
    play.textContent = 'Stream'
    play.classList.remove('pause')
  }
  function reset() {
    pause()
    const item = presets[lab ? $('#preset').selectedIndex : 0]
    stream = createAnswerMarkdownStream({ streaming: true, includeRanges: lab, ...item.options })
    blocks = []
    log = []
    changed = false
    const first = item.text.indexOf('\n\n') + 2
    chunks = [item.text.slice(0, first), ...item.text.slice(first).match(/.{1,5}/gsu)]
    slider.max = chunks.length
    if (lab) {
      $('#hint').textContent = item.hint
      $('#event').textContent = ''
      panel.scrollTop = 0
    }
    update(chunks.length)
  }
  play.onclick = () => {
    if (timer) return pause()
    if (lab) $('#event').textContent = ''
    if (+slider.value === chunks.length) update(0)
    play.textContent = 'Pause'
    play.classList.add('pause')
    timer = setInterval(() => {
      update(+slider.value + 1)
      if (+slider.value === chunks.length) pause()
    }, lab ? 145 : 95)
  }
  slider.oninput = () => {
    pause()
    if (lab) $('#event').textContent = ''
    update(+slider.value)
  }
  if (lab) {
    $('#preset').onchange = reset
    $('#edit').onclick = () => {
      pause()
      changed = !changed
      chunks[0] = chunks[0].replace(changed ? /^# / : /^# Revised: /, changed ? '# Revised: ' : '# ')
      const previous = stream.stats().invalidations
      update(+slider.value)
      if (panel.getAttribute('aria-labelledby') !== 'diff') panel.scrollTop = 0
      $('#event').textContent = `First line edited · ${count(stream.stats().invalidations - previous, 'cache reset')}`
    }
    const tabs = [...root.querySelectorAll('[role=tab]')]
    tabs.forEach((button, index) => {
      button.onclick = () => {
        for (const other of tabs) {
          other.tabIndex = other === button ? 0 : -1
          other.setAttribute('aria-selected', String(other === button))
        }
        panel.setAttribute('aria-labelledby', button.id)
        panel.scrollTop = 0
        inspect()
      }
      button.onkeydown = event => {
        const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key]
        if (next == null) return
        event.preventDefault()
        const tab = tabs.at(next % tabs.length)
        tab.focus()
        tab.click()
      }
    })
    $('#ranges').onchange = inspect
  }
  reset()
}
function specimen() {
  const base = [headline.trim(), kpis, chart, refs, thought].join('\n\n') + '\n\n'
  const tail = 'June set a **new high'
  const speed = $('#speed')
  const play = $('#replay')
  let cursor = tail.length, timer
  function draw() {
    const options = {
      streaming: $('input[name=mode]:checked').value === 'streaming',
      ...($('input[name=policy]:checked').value === 'host' && { acceptReference }),
      ...($('#custom').checked && { customFences }),
    }
    render($('#answer'), parseAnswerMarkdown(base + tail.slice(0, cursor), options), 'specimen')
    $('#answer').classList.toggle('cursor', options.streaming)
  }
  function pause() {
    clearTimeout(timer)
    timer = null
    play.textContent = 'Stream'
    play.classList.remove('pause')
  }
  function advance() {
    cursor++
    draw()
    if (cursor >= tail.length) pause()
    else timer = setTimeout(advance, 1000 / +speed.value)
  }
  play.onclick = () => {
    if (timer) return pause()
    if (cursor === tail.length) cursor = 0
    play.textContent = 'Pause'
    play.classList.add('pause')
    advance()
  }
  speed.oninput = () => {
    $('#rate').textContent = speed.value + '/s'
    speed.parentElement.style.setProperty('--progress', (speed.value - 1) / 15)
  }
  speed.oninput()
  for (const input of document.querySelectorAll('[name=mode], [name=policy], #custom')) input.onchange = draw
  draw()
}
function benchmark() {
  const chunks = Array.from({ length: 200 }, (_, i) => `Entry ${i}: **loans** for *June*.\n\n`)
  const opts = { streaming: true }
  const stream = createAnswerMarkdownStream(opts)
  let text = '', final, update
  const before = performance.now()
  for (const chunk of chunks) update = stream.append(chunk)
  const middle = performance.now()
  for (const chunk of chunks) final = parseAnswerMarkdown(text += chunk, opts)
  const end = performance.now()
  if (JSON.stringify(update.blocks) !== JSON.stringify(final)) throw Error('Different final blocks')
  document.querySelectorAll('#timings strong').forEach((node, i) => {
    const ms = i ? end - middle : middle - before
    node.textContent = ms < 0.01 ? '<0.01 ms' : `${ms.toFixed(2)} ms`
  })
}
export function init() {
  player($('#preview'), [{ text: preview }])
  player($('#lab'), examples)
  specimen()
  $('#run').onclick = () => {
    try { benchmark() } catch { $('#failure').hidden = false }
  }
  $('#flip').onclick = () => {
    const raw = $('#preview').classList.toggle('show-source')
    $('#flip').textContent = raw ? 'Answer' : 'Source'
  }
}
