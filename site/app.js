const $ = selector => document.querySelector(selector)
const html = document.documentElement
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const nav = $('.nav')
const hero = $('#top')
const footer = $('#footer')
const toggle = $('#theme-toggle')
let repaint = () => {}
const fontsReady = document.fonts.ready
const visualReady = import('./shader.js').then(shader => {
  repaint = shader.repaint
  return shader.visualReady
}).catch(() => false)
Promise.all([fontsReady, visualReady]).then(() => html.classList.add('ready'))
import('./examples.js').then(module => {
  module.init()
  html.classList.add('live')
}).catch(() => { $('#failure').hidden = false })

function scrollState() {
  const top = footer.getBoundingClientRect().top
  const show = hero.getBoundingClientRect().bottom <= 1 && top > 64
  if (show !== !nav.inert) {
    nav.inert = !show
    nav.dataset.visible = String(show)
  }
  const travel = Math.max(0, Math.min(1, (html.scrollHeight - innerHeight - scrollY) / innerHeight))
  footer.style.setProperty('--travel', motion.matches ? 0 : travel)
}
addEventListener('scroll', scrollState, { passive: true })
new ResizeObserver(scrollState).observe(document.body)
motion.addEventListener('change', scrollState)
scrollState()
$('.nav .brand').onclick = () => $('#hero-title').focus({ preventScroll: true })
addEventListener('keydown', event => {
  if (event.key === 'Tab') html.style.scrollBehavior = 'auto'
})
for (const type of ['pointerdown', 'wheel']) addEventListener(type, () => html.style.removeProperty('scroll-behavior'), { passive: true })

toggle.setAttribute('aria-pressed', String(html.dataset.theme === 'dark'))
toggle.onclick = () => {
  html.classList.add('theme-switching')
  const dark = html.dataset.theme !== 'dark'
  html.dataset.theme = dark ? 'dark' : 'light'
  toggle.setAttribute('aria-pressed', String(dark))
  try { localStorage.setItem('answer-theme', html.dataset.theme) } catch {}
  repaint()
  requestAnimationFrame(() => requestAnimationFrame(() => html.classList.remove('theme-switching')))
}
for (const ink of document.querySelectorAll('[name=ink]')) ink.onchange = () => {
  html.dataset.ink = ink.value
  repaint()
}
for (const button of document.querySelectorAll('[data-copy]')) {
  let timer
  button.onclick = async () => {
    const code = button.previousElementSibling
    try {
      await navigator.clipboard.writeText(code.textContent)
      button.querySelector('use').setAttribute('href', '#check')
      $('#copied').textContent = 'Commands copied.'
      clearTimeout(timer)
      timer = setTimeout(() => {
        button.querySelector('use').setAttribute('href', '#copy')
        $('#copied').textContent = ''
      }, 1800)
    } catch {
      getSelection().selectAllChildren(code)
      $('#copied').textContent = 'Commands selected. Use your device’s copy shortcut.'
    }
  }
}
const loadTrack = () => {
  const mod = ['.', 'track.js'].join('/')
  import(mod).then(m => m.initTracking?.()).catch(() => {})
}
if (document.readyState === 'complete') loadTrack()
else addEventListener('load', loadTrack, { once: true })
