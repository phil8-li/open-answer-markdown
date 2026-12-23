// Time real 256-byte continuations after a large prefix. No lazy block field
// access, patch replay, rendering, or one-shot reference work inside the timer.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const { createAnswerMarkdownStream, parseAnswerMarkdown } = await import(
  pathToFileURL(resolve(process.argv[2] ?? 'dist/index.js')))
const warmups = 2, rounds = 5, continuations = 20, bytes = 256
const options = { streaming: true }
const shapes = {
  paragraph: ['', 'An **important** result with *more* evidence and `code`. '],
  table: ['| A | B |\n| -- | -- |\n', '| **alpha** | beta |\n'],
  list: ['', '- An **item** with `code`\n'],
  quote: ['', '> An **item** with `code`\n'],
  fence: ['```js\n', '  const value = 123;\n'],
  mixed: ['', '# Report\n\nAn **important** result.\n\n- item\n\n'],
}
function source(shape, size) {
  const [header, pattern] = shapes[shape]
  return (header + pattern.repeat(Math.ceil(size / pattern.length))).slice(0, size)
}
function report(labels, times, stats) {
  times.sort((a, b) => a - b)
  const q = p => +times[Math.ceil(p * times.length) - 1].toFixed(4)
  console.log(JSON.stringify({ ...labels, warmups, rounds, n: times.length, p50Ms: q(.50),
    p95Ms: times.length >= 20 ? q(.95) : undefined,
    p99Ms: times.length >= 100 ? q(.99) : undefined,
    maxMs: q(1), reparsedChars: stats.reparsedChars, totalChars: stats.totalChars }))
}
for (const shape in shapes) {
  for (const kib of [100, 1024]) {
    for (const mode of shape === 'mixed' ? ['append', 'call'] : ['append']) {
      const initial = kib * 1024
      const text = source(shape, initial + continuations * bytes)
      const expected = parseAnswerMarkdown(text, options)
      const times = []
      let stats
      for (let round = -warmups; round < rounds; round++) {
        const stream = createAnswerMarkdownStream(options)
        stream.append(text.slice(0, initial))
        let result
        for (let i = initial; i < text.length; i += bytes) {
          const next = text.slice(mode === 'append' ? i : 0, i + bytes)
          const t = performance.now()
          result = mode === 'append' ? stream.append(next) : stream(next)
          const elapsed = performance.now() - t
          if (round >= 0) times.push(elapsed)
        }
        assert.deepEqual(result.blocks ?? result, expected)
        stats = stream.stats()
      }
      report({ shape, mode, kib, bytes }, times, stats)
    }
  }
}
// Fixed chunk size, doubling document length. Time the entire ingestion,
// including the first chunk. Compare parser work independently of GC noise.
for (const shape of ['paragraph', 'table', 'list', 'quote', 'fence']) {
  for (const kib of [16, 32, 64, 128, 256, 512, 1024]) {
    const text = source(shape, kib * 1024)
    const expected = parseAnswerMarkdown(text, options)
    const times = []
    let stats
    const chunk = 16384
    for (let round = -warmups; round < rounds; round++) {
      const stream = createAnswerMarkdownStream(options)
      let result
      const start = performance.now()
      for (let i = 0; i < text.length; i += chunk) result = stream.append(text.slice(i, i + chunk))
      const elapsed = performance.now() - start
      if (round >= 0) times.push(elapsed)
      assert.deepEqual(result.blocks, expected)
      stats = stream.stats()
    }
    report({ shape, mode: 'curve', kib, bytes: chunk }, times, stats)
  }
}
