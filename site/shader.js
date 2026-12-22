// MIT. Baselines bend around a moving insertion point. Motion comes only from the pointer.
import { mountShader } from './family-shader.js'

const hero = `
precision highp float;
varying vec2 v_uv;
uniform vec2 u_pointer, u_resolution;
uniform vec3 u_colorA, u_bg;
void main() {
  vec2 p = v_uv;
  vec2 d = (p-u_pointer)*vec2(u_resolution.x/u_resolution.y,1.0);
  float r = length(d);
  float margin = smoothstep(0.18,0.57,abs(p.x-0.5));
  float nib = exp(-5.0*r*r);
  float bend = margin*(0.056*sin(p.x*9.0+p.y*3.0)+0.065*cos(p.y*6.0-p.x*5.0));
  float y = p.y + bend + nib*0.021*sin(23.0*r);
  float row = y*clamp(u_resolution.y/17.0,24.0,58.0);
  float line = 1.0-smoothstep(0.005,0.072,abs(fract(row)-0.5));
  float ink = (0.042+0.26*margin)*line + margin*0.09 + nib*0.034;
  gl_FragColor = vec4(mix(u_bg,u_colorA,ink),1.0);
}`
const footer = `
precision highp float;
varying vec2 v_uv;
uniform vec2 u_pointer, u_resolution;
uniform vec3 u_colorA, u_bg;
void main() {
  vec2 p = v_uv;
  vec2 d = (p-u_pointer)*vec2(u_resolution.x/u_resolution.y,1.0);
  float pool = exp(-6.5*dot(d,d));
  float curl = 0.09*cos(5.8*p.x+2.4*p.y)+0.025*sin(14.0*p.x-4.0*p.y);
  float row = (1.0-p.y+curl-0.075*pool)*48.0;
  float line = 1.0-smoothstep(0.01,0.09,abs(fract(row)-0.5));
  float ink = 0.05+0.13*pool+line*(0.12+0.23*pool);
  gl_FragColor = vec4(mix(u_bg,u_colorA,ink),1.0);
}`
function palette() {
  const css = getComputedStyle(document.documentElement)
  return { colorA: css.getPropertyValue('--accent'), bg: css.getPropertyValue('--bg') }
}
function mount(selector, fragment, defer) {
  const host = document.querySelector(selector)
  return mountShader({ host, fragment, defer, pointerTarget: host.parentElement, ...palette() })
}
const top = mount('.hero-shader', hero, false)
const end = mount('.footer-shader', footer, true)
export const visualReady = top.ready
export function repaint() {
  for (const instance of [top, end]) instance.setPalette(palette())
}
