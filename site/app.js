import { announce, initFamily } from './family-motion.js'

initFamily()

const button = document.querySelector('#hero-run')
const range = document.querySelector('#demo-range')
import('./examples.js').then(module => {
  module.init()
  document.documentElement.classList.add('live')
}).catch(() => {
  button.disabled = range.disabled = true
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
