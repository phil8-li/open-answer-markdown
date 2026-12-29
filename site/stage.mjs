import { copyFileSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

export const files = [
  'index.html', 'styles.css', 'app.js', 'examples.js', 'family-motion.js',
  'track.js', 'favicon.ico', 'favicon.svg', 'og.jpg', 'index.md', 'setup.md', 'llms.txt',
  'llms-full.txt', 'robots.txt', 'sitemap.xml', 'compare/index.html', 'compare/index.md',
  'fonts/InstrumentSans-wdth-wght-latin.woff2', 'fonts/FragmentMono-latin.woff2',
  'fonts/OFL-InstrumentSans.txt', 'fonts/OFL-FragmentMono.txt', 'LICENSE', ...[
    'index', 'types', 'answer-chart', 'answer-markdown', 'schema', 'answer-engine',
    'answer-document', 'answer-document-types', 'answer-change', 'answer-content', 'answer-shape',
    'write-markdown', 'reuse-blocks',
  ].map(name => `dist/${name}.js`),
]
export function source(file) {
  return join(import.meta.dirname, file === 'LICENSE' || file.startsWith('dist/') ? '..' : '.', file)
}
if (import.meta.main) {
  const target = resolve(process.argv[2] || '.site')
  mkdirSync(target, { recursive: true })
  if (readdirSync(target).length) throw Error('Choose an empty destination for the Pages build')
  for (const file of files) {
    mkdirSync(dirname(join(target, file)), { recursive: true })
    copyFileSync(source(file), join(target, file))
  }
  writeFileSync(join(target, '.nojekyll'), '')
  console.log(`Staged ${files.length} files plus .nojekyll`)
}
