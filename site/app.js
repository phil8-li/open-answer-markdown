import { announce, initFamily } from './family-motion.js'

initFamily()

const footerCopy = document.querySelector('#footer-run')
if (footerCopy) footerCopy.disabled = false

const controls = () => document.querySelectorAll('#hero-run, #demo-range, #demo-copy, #demo [data-tabs] button')
import('./examples.js').then(module => {
  module.init()
  document.documentElement.classList.add('live')
}).catch(() => {
  for (const el of controls()) el.disabled = true
  const message = 'The live demo did not load. This is a sample.'
  for (const id of ['#hero-status', '#demo-status']) document.querySelector(id).textContent = message
  announce(message)
})

const loadTrack = () => {
  const mod = ['.', 'track.js'].join('/')
  import(mod).then(m => m.initTracking?.()).catch(() => {})
}
if (document.readyState === 'complete') loadTrack()
else addEventListener('load', loadTrack, { once: true })
