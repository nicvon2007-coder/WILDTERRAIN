import type { Action, Input } from '../engine/input'

type ShowroomTouch = { drag(dx: number, dy: number): void; wheel(d: number): void }

/**
 * On-screen touch controls: floating joystick on the left, drag-to-look (and pinch zoom) on the
 * right, and action buttons tagged with `data-touch="<action>"`. Hold buttons (sprint, brake,
 * jump, shutter) stay down while pressed; the rest are taps. In the garage/wardrobe the same
 * gestures orbit and zoom the showroom. Enabled automatically on the first touch.
 */
const HOLD: Action[] = ['sprint', 'brake', 'jump', 'shutter']

export class TouchControls {
  private stickId: number | null = null
  private lookId: number | null = null
  private origin = { x: 0, y: 0 }
  private last = { x: 0, y: 0 }
  private pinch = new Map<number, { x: number; y: number }>()
  private pinchDist = 0
  private sprintHeld = false
  private readonly stick: HTMLElement
  private readonly knob: HTMLElement

  constructor(root: HTMLElement, private readonly input: Input, private readonly active: () => boolean, private readonly showroom: () => ShowroomTouch | null) {
    const layer = root.querySelector<HTMLElement>('.touch')!
    this.stick = layer.querySelector('.touch-stick')!
    this.knob = this.stick.querySelector('i')!
    const radius = 58
    const enable = () => document.body.classList.add('has-touch')
    if (matchMedia('(pointer: coarse)').matches) enable()
    window.addEventListener('touchstart', enable, { once: true, passive: true })
    window.addEventListener('pointerdown', e => {
      if (e.pointerType === 'touch') this.input.method = 'touch'
    }, { capture: true })

    const canvas = document.querySelector<HTMLCanvasElement>('#game')!
    canvas.addEventListener('pointerdown', e => {
      if (e.pointerType !== 'touch') return
      if (this.showroom()) {
        this.addLook(e)
        return
      }
      if (!this.active()) return
      if (e.clientX < window.innerWidth * 0.42 && this.stickId === null) {
        this.stickId = e.pointerId
        this.origin = { x: e.clientX, y: e.clientY }
        this.stick.style.left = `${e.clientX}px`
        this.stick.style.top = `${e.clientY}px`
        this.stick.classList.add('is-active')
      } else this.addLook(e)
    })
    window.addEventListener('pointermove', e => {
      if (e.pointerType !== 'touch') return
      if (e.pointerId === this.stickId) {
        const rx = e.clientX - this.origin.x, ry = e.clientY - this.origin.y
        const len = Math.hypot(rx, ry)
        const k = len > radius ? radius / len : 1
        const dx = rx * k, dy = ry * k
        this.knob.style.transform = `translate(${dx}px, ${dy}px)`
        this.input.setTouchMove(dx / radius, -dy / radius)
        // Dragging well past the rim sprints, like most mobile third-person games.
        this.input.setTouchButton('sprint', len > radius * 1.45 || this.sprintHeld)
        return
      }
      if (!this.pinch.has(e.pointerId)) return
      this.pinch.set(e.pointerId, { x: e.clientX, y: e.clientY })
      const sr = this.showroom()
      if (this.pinch.size >= 2) {
        const d = this.spread()
        if (this.pinchDist > 0) {
          const delta = (this.pinchDist - d) * 0.02
          if (sr) sr.wheel(delta)
          else this.input.addZoom(delta)
        }
        this.pinchDist = d
      } else if (e.pointerId === this.lookId) {
        const dx = e.clientX - this.last.x, dy = e.clientY - this.last.y
        if (sr) sr.drag(dx, dy)
        else this.input.addTouchLook(dx, dy)
        this.last = { x: e.clientX, y: e.clientY }
      }
    })
    const end = (e: PointerEvent) => {
      if (e.pointerId === this.stickId) {
        this.stickId = null
        this.knob.style.transform = ''
        this.stick.classList.remove('is-active')
        this.input.setTouchMove(0, 0)
        if (!this.sprintHeld) this.input.setTouchButton('sprint', false)
      }
      if (this.pinch.delete(e.pointerId)) {
        this.pinchDist = this.pinch.size >= 2 ? this.spread() : 0
        if (e.pointerId === this.lookId) this.lookId = null
        if (this.pinch.size === 1) {
          const [id, p] = [...this.pinch.entries()][0]
          this.lookId = id
          this.last = { ...p }
        }
      }
    }
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)

    for (const btn of root.querySelectorAll<HTMLElement>('[data-touch]')) {
      const action = btn.dataset.touch as Action
      const hold = HOLD.includes(action)
      btn.addEventListener('pointerdown', e => {
        e.preventDefault()
        e.stopPropagation()
        btn.setPointerCapture?.(e.pointerId)
        btn.classList.add('is-down')
        if (action === 'sprint') this.sprintHeld = true
        this.input.setTouchButton(action, true)
        // Space doubles as jump and handbrake; mirror that on touch.
        if (action === 'brake') this.input.setTouchButton('jump', true)
        if (!hold) window.setTimeout(() => this.input.setTouchButton(action, false), 80)
      })
      const up = () => {
        btn.classList.remove('is-down')
        if (action === 'sprint') this.sprintHeld = false
        if (hold) this.input.setTouchButton(action, false)
        if (action === 'brake') this.input.setTouchButton('jump', false)
      }
      btn.addEventListener('pointerup', up)
      btn.addEventListener('pointercancel', up)
      btn.addEventListener('contextmenu', e => e.preventDefault())
    }
  }

  private addLook(e: PointerEvent): void {
    this.pinch.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (this.pinch.size === 1) {
      this.lookId = e.pointerId
      this.last = { x: e.clientX, y: e.clientY }
    } else {
      this.lookId = null
      this.pinchDist = this.spread()
    }
  }

  private spread(): number {
    const pts = [...this.pinch.values()]
    if (pts.length < 2) return 0
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
  }
}
