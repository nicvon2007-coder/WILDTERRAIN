import type { Audio } from '../engine/audio'
import type { Input } from '../engine/input'
import type { Quality, SaveData, SaveStore } from '../engine/save'
import {
  ACCESSORIES, BIOMES, FINISHES, OUTFIT_PRESETS, PAINTS, RIMS, SPECIES, UPGRADES, VEHICLES, WARDROBE,
  isUnlocked, levelForXp, unlockText, vehicleById, type BiomeId, type Finish, type SlotId, type VehicleId, type AccessoryId, type UpgradeId,
} from '../game/data'
import type { Game, HudState, PhotoResult } from '../game/game'
import type { Camp } from '../game/terrain'

export type Screen = 'boot' | 'title' | 'loading' | 'hud' | 'pause' | 'settings' | 'controls' | 'map' | 'journal' | 'camp' | 'garage' | 'wardrobe' | 'regions'
export type UiActions = {
  play(): void
  resume(): void
  quit(): void
  settings(patch: Partial<SaveData>): void
  menuOpened(): void
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
const fmt = (n: number) => Math.round(n).toLocaleString('en-US')
const ICON = {
  credits: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7v10M9 9.5c0-1.2 1.3-2 3-2s3 .8 3 2-1.3 1.8-3 2.2-3 1-3 2.3 1.3 2 3 2 3-.8 3-2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7Z" fill="currentColor"/><circle cx="12" cy="9" r="2.6" fill="#111"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1" fill="currentColor"/><rect x="14" y="4" width="4" height="16" rx="1" fill="currentColor"/></svg>',
  lock: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2" fill="currentColor"/><path d="M8 10V7a4 4 0 0 1 8 0v3" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
  camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h3l2-3h6l2 3h3v13H4Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><circle cx="12" cy="13" r="4" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
}
const SLOT_ORDER: SlotId[] = ['face', 'hair', 'skin', 'hat', 'jacket', 'shirt', 'trousers', 'shoes', 'gloves', 'backpack', 'glasses']

/**
 * DOM UI over the canvas: title, HUD (GPS minimap, compass, speedometer, prompts), pause,
 * settings, world map with fast travel, wildlife journal, camp services, garage and wardrobe.
 */
export class Ui {
  screen: Screen = 'boot'
  game?: Game
  private readonly root: HTMLElement
  private stack: Screen[] = []
  private cache = new Map<string, string>()
  private mini!: HTMLCanvasElement
  private garageTab = 'paint'
  private wardrobeTab: SlotId | 'outfits' = 'jacket'
  private regionTab: BiomeId = 'himalaya'
  private camp: Camp | null = null
  private toastBox!: HTMLElement
  private rewardBox!: HTMLElement

  constructor(private readonly save: SaveStore, private readonly audio: Audio, private readonly input: Input, private readonly actions: UiActions) {
    this.root = document.getElementById('ui')!
    this.root.innerHTML = this.template()
    this.mini = this.q<HTMLCanvasElement>('.minimap canvas')
    this.toastBox = this.q('.toasts')
    this.rewardBox = this.q('.rewards')
    this.root.addEventListener('click', e => this.onClick(e))
    this.root.addEventListener('input', e => this.onInput(e))
    window.addEventListener('keydown', e => this.onKey(e))
    this.refreshSettings()
  }

  // ─── screens ────────────────────────────────────────────────────────────
  show(screen: Screen): void {
    this.stack = []
    this.setScreen(screen)
  }
  push(screen: Screen): void {
    this.stack.push(this.screen)
    this.setScreen(screen)
  }
  back(): void {
    this.audio.play('ui')
    if (this.screen === 'garage' || this.screen === 'wardrobe') this.game?.closeShowroom()
    const prev = this.stack.pop()
    if (prev && prev !== 'hud') this.setScreen(prev)
    else if (this.game && (this.game.mode === 'paused' || this.game.mode === 'menu')) this.actions.resume()
    else if (prev) this.setScreen(prev)
  }
  private setScreen(screen: Screen): void {
    this.screen = screen
    const overlay = ['pause', 'settings', 'controls', 'map', 'journal', 'camp'].includes(screen)
    for (const el of this.root.querySelectorAll<HTMLElement>('[data-screen]')) {
      const s = el.dataset.screen
      const active = s === screen || (s === 'hud' && overlay && !!this.game && this.game.mode !== 'title')
      el.classList.toggle('is-active', active)
      el.setAttribute('aria-hidden', String(!active))
    }
    this.root.dataset.activeScreen = screen
    document.body.classList.toggle('in-showroom', screen === 'garage' || screen === 'wardrobe')
    if (screen === 'title') this.renderTitle()
    if (screen === 'map') this.renderMap()
    if (screen === 'journal') this.renderJournal()
    if (screen === 'garage') this.renderGarage()
    if (screen === 'wardrobe') this.renderWardrobe()
    if (screen === 'regions') this.renderRegions()
    if (screen === 'camp') this.renderCamp()
  }

  setBootProgress(p: number, text = 'Preparing expedition'): void {
    for (const bar of this.root.querySelectorAll<HTMLElement>('.boot-bar i')) bar.style.transform = `scaleX(${Math.max(0.03, Math.min(1, p))})`
    for (const t of this.root.querySelectorAll<HTMLElement>('.boot-text')) t.textContent = text
  }

  // ─── template ───────────────────────────────────────────────────────────
  private template(): string {
    const slider = (key: string, label: string, min: number, max: number, step: number) =>
      `<label class="row"><span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" data-setting="${key}"><output data-out="${key}"></output></label>`
    const toggle = (key: string, label: string) => `<label class="row"><span>${label}</span><button class="toggle" data-toggle="${key}" role="switch"><i></i></button></label>`
    return `
<section class="screen boot" data-screen="boot">
  <div class="brand"><div class="logo-text">WILD <b>TERRAIN</b></div><div class="tagline">Open-world off-road expedition</div></div>
  <div class="boot-bar"><i></i></div><div class="boot-text">Preparing expedition</div>
</section>
<section class="screen loading" data-screen="loading">
  <div class="brand small"><div class="logo-text">WILD <b>TERRAIN</b></div></div>
  <div class="boot-bar"><i></i></div><div class="boot-text"></div>
</section>
<section class="screen title" data-screen="title">
  <div class="title-shade"></div>
  <div class="title-left">
    <div class="brand"><div class="logo-text">WILD <b>TERRAIN</b></div><div class="tagline">Open-world off-road expedition simulator</div></div>
    <nav class="menu">
      <button class="btn primary" data-action="play">Continue expedition</button>
      <button class="btn" data-action="regions">Regions</button>
      <button class="btn" data-action="garage">Garage</button>
      <button class="btn" data-action="wardrobe">Wardrobe</button>
      <button class="btn" data-action="journal">Wildlife journal</button>
      <button class="btn" data-action="settings">Settings</button>
    </nav>
    <div class="title-stats"></div>
  </div>
  <div class="title-foot">Explore four wild regions · drive · photograph wildlife · not a race</div>
</section>
<section class="screen hud" data-screen="hud">
  <div class="hud-tl">
    <div class="lvl"><b data-hud="level">1</b><div><small>Explorer level</small><div class="xpbar"><i data-xpbar></i></div></div></div>
    <div class="credits">${ICON.credits}<span data-hud="credits">0</span></div>
  </div>
  <div class="compass"><div class="compass-strip"></div><i class="compass-cp"></i><b class="compass-tick"></b></div>
  <div class="hud-tr"><div data-hud="biome" class="biome"></div><div class="env"><span data-hud="clock"></span><span data-hud="weather"></span><span data-hud="temp"></span></div>
    <button class="icon-btn pause-btn" data-action="pause" aria-label="Pause">${ICON.pause}</button></div>
  <div class="minimap"><canvas width="220" height="220"></canvas><div class="objective"><b data-hud="objective"></b><span data-hud="distance"></span></div></div>
  <div class="speedo"><div class="spd"><b data-hud="speed">0</b><small>km/h</small></div><div class="gear"><b data-hud="gear">1</b><span class="tag" data-tag="low">4L</span><span class="tag" data-tag="lights">LIGHTS</span></div><div class="vname" data-hud="vehicle"></div></div>
  <div class="prompt"><kbd data-hud="promptKey"></kbd><span data-hud="prompt"></span></div>
  <div class="hint" data-hud="hint"></div>
  <div class="camname" data-hud="cam"></div>
  <div class="viewfinder"><i class="c tl"></i><i class="c tr"></i><i class="c bl"></i><i class="c br"></i><i class="focus"></i><div class="vf-info"><span data-hud="fov"></span> · Q exit · wheel zoom</div>
    <button class="shutter" data-action="shutter" aria-label="Take photo">${ICON.camera}</button>
    <input class="zoom" type="range" min="18" max="75" step="1" value="50" data-zoom aria-label="Zoom"></div>
  <div class="flash"></div>
  <div class="banner"><h2></h2><p></p></div>
  <div class="rewards"></div>
  <div class="toasts"></div>
  <div class="photo-card"><img alt=""><div><b></b><span></span></div></div>
  <div class="touch">
    <div class="touch-stick"><i></i></div>
    <div class="tbtns">
      <button data-touch="jump" class="tb big foot-only">JUMP</button>
      <button data-touch="sprint" class="tb foot-only">SPRINT</button>
      <button data-touch="brake" class="tb big drive-only">BRAKE</button>
      <button data-touch="interact" class="tb">E</button>
      <button data-touch="vehicle" class="tb">CAR</button>
      <button data-touch="camera" class="tb">CAM</button>
      <button data-touch="photo" class="tb">${ICON.camera}</button>
      <button data-touch="lowRange" class="tb drive-only">4L</button>
      <button data-touch="map" class="tb">MAP</button>
    </div>
  </div>
</section>
<section class="screen panel-screen pause" data-screen="pause">
  <div class="panel narrow"><h2>Expedition paused</h2>
    <nav class="menu">
      <button class="btn primary" data-action="resume">Resume</button>
      <button class="btn" data-action="map">World map</button>
      <button class="btn" data-action="journal">Wildlife journal</button>
      <button class="btn" data-action="garage">Garage</button>
      <button class="btn" data-action="wardrobe">Wardrobe</button>
      <button class="btn" data-action="settings">Settings</button>
      <button class="btn" data-action="controls">Controls</button>
      <button class="btn ghost" data-action="quit">Save &amp; quit to title</button>
    </nav></div>
</section>
<section class="screen panel-screen settings" data-screen="settings">
  <div class="panel narrow"><h2>Settings</h2>
    ${slider('musicVolume', 'Music', 0, 1, 0.05)}
    ${slider('sfxVolume', 'Sound effects', 0, 1, 0.05)}
    ${slider('sensitivity', 'Camera sensitivity', 0.2, 3, 0.1)}
    ${toggle('invertY', 'Invert camera Y')}
    ${toggle('muted', 'Mute all')}
    ${toggle('reducedMotion', 'Reduce camera shake')}
    <label class="row"><span>Graphics quality</span><div class="seg" data-seg="quality"><button data-value="low">Low</button><button data-value="medium">Medium</button><button data-value="high">High</button></div></label>
    <nav class="menu"><button class="btn" data-action="back">Back</button></nav></div>
</section>
<section class="screen panel-screen controls" data-screen="controls">
  <div class="panel"><h2>Controls</h2>
    <div class="cols">
      <div><h3>On foot</h3><ul class="keys">
        <li><kbd>W A S D</kbd> Move</li><li><kbd>Shift</kbd> Sprint</li><li><kbd>V</kbd> Walk</li><li><kbd>Space</kbd> Jump</li><li><kbd>Mouse</kbd> Camera</li>
        <li><kbd>Wheel</kbd> Camera distance</li><li><kbd>E</kbd> Interact / camps</li><li><kbd>F</kbd> Enter vehicle</li><li><kbd>C</kbd> Camera mode</li><li><kbd>Q</kbd> Photo mode</li></ul></div>
      <div><h3>Driving</h3><ul class="keys">
        <li><kbd>W / S</kbd> Throttle / brake &amp; reverse</li><li><kbd>A / D</kbd> Steer</li><li><kbd>Space</kbd> Handbrake</li><li><kbd>X</kbd> 4L low range</li>
        <li><kbd>L</kbd> Headlights</li><li><kbd>R</kbd> Recover vehicle</li><li><kbd>C</kbd> Cycle 6 cameras</li><li><kbd>F</kbd> Exit vehicle</li></ul></div>
      <div><h3>General</h3><ul class="keys">
        <li><kbd>M</kbd> World map &amp; GPS</li><li><kbd>J</kbd> Wildlife journal</li><li><kbd>N</kbd> Change weather</li><li><kbd>Esc</kbd> Pause</li>
        <li><kbd>Touch</kbd> Left stick moves, drag right side to look</li></ul></div>
    </div>
    <nav class="menu row-menu"><button class="btn" data-action="back">Back</button></nav></div>
</section>
<section class="screen panel-screen map" data-screen="map">
  <div class="panel wide"><div class="panel-head"><h2>World map</h2><div class="tabs region-tabs"></div><button class="btn small" data-action="back">Close</button></div>
    <div class="map-body"><div class="map-wrap"><canvas width="760" height="760"></canvas><div class="map-pins"></div></div>
    <aside class="map-side"></aside></div></div>
</section>
<section class="screen panel-screen journal" data-screen="journal">
  <div class="panel wide"><div class="panel-head"><h2>Wildlife journal</h2><span class="journal-count"></span><button class="btn small" data-action="back">Close</button></div>
    <div class="journal-grid"></div></div>
</section>
<section class="screen panel-screen camp" data-screen="camp">
  <div class="panel narrow"><h2 class="camp-name">Camp</h2><p class="camp-sub">Expedition camp services</p>
    <nav class="menu">
      <button class="btn primary" data-action="rest">Rest</button>
      <button class="btn" data-action="garage">Garage</button>
      <button class="btn" data-action="wardrobe">Wardrobe</button>
      <button class="btn" data-action="map">Fast travel</button>
      <button class="btn" data-action="journal">Wildlife journal</button>
      <button class="btn ghost" data-action="back">Leave camp</button>
    </nav></div>
</section>
<section class="screen panel-screen regions" data-screen="regions">
  <div class="panel wide"><div class="panel-head"><h2>Expedition regions</h2><button class="btn small" data-action="back">Back</button></div><div class="region-grid"></div></div>
</section>
<section class="screen showroom garage" data-screen="garage">
  <div class="sr-top"><h2>Garage</h2><div class="credits">${ICON.credits}<span class="sr-credits"></span></div><button class="btn small" data-action="back">Done</button></div>
  <aside class="sr-panel"><div class="tabs vehicle-tabs"></div><div class="veh-info"></div><div class="tabs garage-tabs"></div><div class="sr-items garage-items"></div></aside>
</section>
<section class="screen showroom wardrobe" data-screen="wardrobe">
  <div class="sr-top"><h2>Wardrobe</h2><button class="btn small" data-action="back">Done</button></div>
  <aside class="sr-panel"><div class="tabs wardrobe-tabs"></div><div class="sr-items wardrobe-items"></div></aside>
</section>`
  }

  // ─── events ─────────────────────────────────────────────────────────────
  private onClick(e: MouseEvent): void {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action], [data-value], [data-toggle], [data-pick]')
    if (!el) return
    const g = this.game
    if (el.dataset.pick) { this.onPick(el); return }
    if (el.dataset.toggle) {
      const key = el.dataset.toggle as 'invertY' | 'muted' | 'reducedMotion'
      this.actions.settings({ [key]: !this.save.data[key] })
      this.refreshSettings()
      this.audio.play('ui')
      return
    }
    if (el.dataset.value && el.parentElement?.dataset.seg === 'quality') {
      this.actions.settings({ quality: el.dataset.value as Quality })
      this.refreshSettings()
      return
    }
    const a = el.dataset.action
    if (!a) return
    this.audio.unlock()
    if (a !== 'play' && a !== 'shutter') this.audio.play('ui')
    switch (a) {
      case 'play': this.actions.play(); break
      case 'resume': this.actions.resume(); break
      case 'pause': window.dispatchEvent(new Event('game:pause')); break
      case 'quit': this.actions.quit(); break
      case 'back': this.back(); break
      case 'settings': this.push('settings'); break
      case 'controls': this.push('controls'); break
      case 'regions': this.push('regions'); break
      case 'map': this.openOverlay('map'); break
      case 'journal': this.openOverlay('journal'); break
      case 'garage': if (g) { this.actions.menuOpened(); g.openShowroom('garage'); this.push('garage') } break
      case 'wardrobe': if (g) { this.actions.menuOpened(); g.openShowroom('wardrobe'); this.push('wardrobe') } break
      case 'rest': g?.rest(); this.back(); break
      case 'shutter': this.input.setTouchButton('shutter', true); window.setTimeout(() => this.input.setTouchButton('shutter', false), 60); break
    }
  }

  openOverlay(kind: 'map' | 'journal'): void {
    this.actions.menuOpened()
    if (this.screen === 'hud') this.stack = ['hud']
    else this.stack.push(this.screen)
    this.setScreen(kind)
  }

  openCamp(c: Camp): void {
    this.camp = c
    this.actions.menuOpened()
    this.stack = ['hud']
    this.setScreen('camp')
  }

  private onPick(el: HTMLElement): void {
    const g = this.game
    if (!g) return
    const [kind, v1, v2] = el.dataset.pick!.split(':')
    const vid = g.garageVehicle
    switch (kind) {
      case 'vehicle': g.showGarageVehicle(v1 as VehicleId); break
      case 'gtab': this.garageTab = v1; break
      case 'paint': g.setPaint(vid, v1); break
      case 'finish': g.setFinish(vid, v1 as Finish); break
      case 'rim': g.setRim(vid, v1); break
      case 'upgrade': g.buyUpgrade(vid, v1 as UpgradeId); break
      case 'acc': g.toggleAccessory(vid, v1 as AccessoryId); break
      case 'reset': g.resetLook(vid); break
      case 'buy': g.buyVehicle(vid); break
      case 'deliver': g.deliverVehicle(vid); break
      case 'wtab': this.wardrobeTab = v1 as SlotId | 'outfits'; break
      case 'item': g.setOutfitItem(v1 as SlotId, v2); break
      case 'preset': g.applyPreset(v1); break
      case 'region': this.regionTab = v1 as BiomeId; this.renderMap(); return
      case 'travel': this.travel(v1, v2 as BiomeId); return
      case 'biome': this.travel('base', v1 as BiomeId); return
    }
    this.audio.play('ui')
    if (this.screen === 'garage') this.renderGarage()
    if (this.screen === 'wardrobe') this.renderWardrobe()
  }

  private async travel(campId: string, biome: BiomeId): Promise<void> {
    const g = this.game
    if (!g) return
    if (!g.canTravel(biome)) { this.audio.play('error'); return }
    const fromTitle = g.mode === 'title'
    if (biome !== g.world?.biome) this.show('loading')
    await g.fastTravel(campId, biome)
    if (fromTitle) { this.actions.play(); return }
    this.stack = []
    this.actions.resume()
  }

  private onInput(e: Event): void {
    const el = e.target as HTMLInputElement
    if (el.dataset.zoom !== undefined && this.game) { this.game.cam.photoFov = Number(el.value); return }
    const key = el.dataset.setting as keyof SaveData | undefined
    if (!key) return
    this.actions.settings({ [key]: Number(el.value) } as Partial<SaveData>)
    this.refreshSettings()
  }

  private onKey(e: KeyboardEvent): void {
    if (e.code === 'Escape' || e.code === 'Backspace') {
      if (['settings', 'controls', 'map', 'journal', 'camp', 'garage', 'wardrobe', 'regions'].includes(this.screen)) { e.preventDefault(); this.back() }
    }
    if (this.screen === 'garage' && this.game && (e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
      const i = VEHICLES.findIndex(v => v.id === this.game!.garageVehicle)
      const n = VEHICLES[(i + (e.code === 'ArrowRight' ? 1 : VEHICLES.length - 1)) % VEHICLES.length]
      this.game.showGarageVehicle(n.id); this.audio.play('ui'); this.renderGarage(); e.preventDefault()
    }
    if ((e.code === 'KeyM' || e.code === 'Tab') && this.screen === 'map') { e.preventDefault(); this.back() }
    if (e.code === 'KeyJ' && this.screen === 'journal') this.back()
  }

  refreshSettings(): void {
    const d = this.save.data
    for (const el of this.root.querySelectorAll<HTMLInputElement>('[data-setting]')) {
      const k = el.dataset.setting as keyof SaveData
      el.value = String(d[k])
      const out = this.root.querySelector(`[data-out="${k}"]`)
      if (out) out.textContent = k === 'sensitivity' ? `${Number(d[k]).toFixed(1)}x` : `${Math.round(Number(d[k]) * 100)}%`
    }
    for (const el of this.root.querySelectorAll<HTMLElement>('[data-toggle]')) el.classList.toggle('is-on', !!d[el.dataset.toggle as keyof SaveData])
    for (const el of this.root.querySelectorAll<HTMLElement>('[data-seg="quality"] button')) el.classList.toggle('is-on', el.dataset.value === d.quality)
  }

  // ─── HUD ────────────────────────────────────────────────────────────────
  private set(key: string, html: string): boolean {
    if (this.cache.get(key) === html) return false
    this.cache.set(key, html)
    for (const el of this.root.querySelectorAll(`[data-hud="${key}"]`)) el.innerHTML = html
    return true
  }

  updateHud(h: HudState): void {
    const g = this.game!
    this.set('level', String(h.level))
    this.q<HTMLElement>('[data-xpbar]').style.transform = `scaleX(${Math.min(1, h.xpInto / Math.max(1, h.xpSpan))})`
    this.set('credits', fmt(h.credits))
    this.set('biome', esc(h.biome))
    this.set('clock', h.clock)
    this.set('weather', h.weather)
    this.set('temp', `${h.temp}°C`)
    this.set('objective', h.objective)
    this.set('distance', h.distance > 1000 ? `${(h.distance / 1000).toFixed(1)} km` : `${Math.round(h.distance)} m`)
    this.set('speed', String(Math.round(h.speed)))
    this.set('gear', h.gear)
    this.set('vehicle', esc(h.vehicleName))
    this.set('prompt', esc(h.prompt))
    this.set('promptKey', this.input.method === 'touch' ? (h.promptKey === 'F' ? 'CAR' : h.promptKey) : h.promptKey)
    this.set('hint', esc(h.hint))
    this.set('fov', `${Math.round(1800 / h.photoFov) / 10}x zoom`)
    const body = document.body.classList
    const hud = this.q('[data-screen="hud"]')
    hud.classList.toggle('driving', h.mode === 'vehicle')
    hud.classList.toggle('photo', h.photo)
    hud.classList.toggle('has-prompt', !!h.prompt)
    hud.classList.toggle('has-hint', !!h.hint)
    body.toggle('is-driving', h.mode === 'vehicle')
    body.toggle('is-photo', h.photo)
    this.q('[data-tag="low"]').classList.toggle('on', h.low)
    this.q('[data-tag="lights"]').classList.toggle('on', h.lights)
    if (this.set('cam', esc(h.cam))) {
      const c = this.q('.camname')
      c.classList.remove('show'); void c.offsetWidth; c.classList.add('show')
    }
    const zoom = this.q<HTMLInputElement>('[data-zoom]')
    if (document.activeElement !== zoom) zoom.value = String(Math.round(h.photoFov))
    this.drawCompass(h)
    this.drawMinimap(g)
  }

  private drawCompass(h: HudState): void {
    const strip = this.q<HTMLElement>('.compass-strip')
    if (!strip.childElementCount) {
      const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
      let html = ''
      for (let k = -1; k <= 1; k++) for (let i = 0; i < 24; i++) {
        const deg = i * 15
        const label = deg % 45 === 0 ? names[deg / 45] : '·'
        html += `<span style="left:${(k * 360 + deg) * 3}px" class="${deg % 90 === 0 ? 'major' : ''}">${label}</span>`
      }
      strip.innerHTML = html
    }
    const bearing = ((Math.atan2(Math.sin(h.heading), -Math.cos(h.heading)) * 180) / Math.PI + 360) % 360
    strip.style.transform = `translateX(${-bearing * 3}px)`
    const info = this.game!.mapInfo()
    const cp = this.q<HTMLElement>('.compass-cp')
    if (info.next) {
      const dx = info.next.x - info.player.x, dz = info.next.z - info.player.z
      const b = ((Math.atan2(dx, -dz) * 180) / Math.PI + 360) % 360
      let rel = b - bearing
      rel = ((rel + 540) % 360) - 180
      cp.style.transform = `translateX(${Math.max(-150, Math.min(150, rel * 3))}px)`
      cp.style.opacity = '1'
    } else cp.style.opacity = '0'
  }

  private drawMinimap(g: Game): void {
    const info = g.mapInfo()
    const c = this.mini
    const ctx = c.getContext('2d')!
    const S = c.width, R = S / 2
    const src = info.canvas
    const scale = 1.15 // canvas px per map px (~280 m radius)
    ctx.clearRect(0, 0, S, S)
    ctx.save()
    ctx.beginPath()
    ctx.arc(R, R, R - 3, 0, Math.PI * 2)
    ctx.clip()
    ctx.fillStyle = '#1a1c1e'
    ctx.fillRect(0, 0, S, S)
    ctx.translate(R, R)
    const heading = g.cam.camera.getWorldDirection(new (g.cam.camera.position.constructor as { new(): import('three').Vector3 })())
    const yaw = Math.atan2(heading.x, heading.z)
    ctx.rotate(yaw + Math.PI)
    const px = info.player.x * src.width, pz = info.player.z * src.height
    ctx.scale(scale, scale)
    ctx.globalAlpha = 0.92
    ctx.drawImage(src, -px, -pz)
    ctx.globalAlpha = 1
    const toLocal = (x: number, z: number) => ({ x: x * src.width - px, y: z * src.height - pz })
    // Checkpoints.
    for (const cp of info.checkpoints) {
      const p = toLocal(cp.x, cp.z)
      ctx.fillStyle = cp.done ? 'rgba(180,180,170,0.6)' : 'rgba(255,190,90,0.55)'
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2); ctx.fill()
    }
    for (const cmp of info.camps) {
      const p = toLocal(cmp.x, cmp.z)
      ctx.fillStyle = cmp.found ? '#6fd3c7' : 'rgba(111,211,199,0.45)'
      ctx.fillRect(p.x - 3, p.y - 3, 6, 6)
    }
    for (const v of info.vehicles) {
      const p = toLocal(v.x, v.z)
      ctx.fillStyle = '#e9e4da'
      ctx.beginPath(); ctx.arc(p.x, p.y, 2.6, 0, Math.PI * 2); ctx.fill()
    }
    ctx.restore()
    // Next checkpoint (clamped to rim = GPS direction).
    if (info.next) {
      const lx = (info.next.x - info.player.x) * src.width * scale, lz = (info.next.z - info.player.z) * src.height * scale
      const a = yaw + Math.PI
      let x = lx * Math.cos(a) - lz * Math.sin(a), y = lx * Math.sin(a) + lz * Math.cos(a)
      const d = Math.hypot(x, y)
      const edge = R - 12
      if (d > edge) { x *= edge / d; y *= edge / d }
      ctx.save()
      ctx.translate(R + x, R + y)
      ctx.fillStyle = '#ffb347'
      ctx.strokeStyle = '#1a1208'
      ctx.lineWidth = 2
      ctx.beginPath(); ctx.arc(0, 0, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
      ctx.fillStyle = '#1a1208'
      ctx.font = 'bold 9px ManusCC0, sans-serif'
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText(String(info.checkpoints.filter(c => c.done).length + 1), 0, 0.5)
      ctx.restore()
    }
    // Player arrow (map is heading-up; arrow shows body facing relative to camera).
    ctx.save()
    ctx.translate(R, R)
    ctx.rotate(-(info.player.yaw - yaw))
    ctx.fillStyle = '#fff'
    ctx.strokeStyle = '#111'
    ctx.lineWidth = 1.5
    ctx.beginPath(); ctx.moveTo(0, -9); ctx.lineTo(6.5, 7); ctx.lineTo(0, 3.5); ctx.lineTo(-6.5, 7); ctx.closePath(); ctx.fill(); ctx.stroke()
    ctx.restore()
    // North marker on the rim.
    const na = yaw + Math.PI
    const nx = -Math.sin(-na) * 0, ny = 0
    void nx; void ny
    const north = { x: -(-1) * Math.sin(na) * 0, y: 0 }
    void north
    const vx = 0, vz = -1
    const rx = vx * Math.cos(na) - vz * Math.sin(na), ry = vx * Math.sin(na) + vz * Math.cos(na)
    ctx.fillStyle = '#f2a33a'
    ctx.font = 'bold 12px ManusCC0, sans-serif'
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText('N', R + rx * (R - 12), R + ry * (R - 12))
    ctx.strokeStyle = 'rgba(255,255,255,0.25)'
    ctx.lineWidth = 2
    ctx.beginPath(); ctx.arc(R, R, R - 3, 0, Math.PI * 2); ctx.stroke()
  }

  // ─── notifications ──────────────────────────────────────────────────────
  toast(text: string, kind: 'info' | 'reward' | 'warn' = 'info'): void {
    const el = document.createElement('div')
    el.className = `toast ${kind}`
    el.textContent = text
    this.toastBox.prepend(el)
    while (this.toastBox.childElementCount > 4) this.toastBox.lastElementChild!.remove()
    window.setTimeout(() => el.classList.add('out'), 3400)
    window.setTimeout(() => el.remove(), 3900)
  }

  reward(title: string, xp: number, credits: number): void {
    const el = document.createElement('div')
    el.className = 'reward'
    el.innerHTML = `<b>${esc(title)}</b><span>+${fmt(xp)} XP</span>${credits ? `<span class="cr">+${fmt(credits)} cr</span>` : ''}`
    this.rewardBox.append(el)
    while (this.rewardBox.childElementCount > 3) this.rewardBox.firstElementChild!.remove()
    window.setTimeout(() => el.classList.add('out'), 3200)
    window.setTimeout(() => el.remove(), 3800)
  }

  banner(title: string, sub: string): void {
    const b = this.q('.banner')
    b.querySelector('h2')!.textContent = title
    b.querySelector('p')!.textContent = sub
    b.classList.remove('show'); void (b as HTMLElement).offsetWidth; b.classList.add('show')
  }

  levelUp(level: number, unlocks: string[]): void {
    this.banner(`Level ${level}`, unlocks.length ? unlocks.join(' · ') : 'Your expedition skills improve')
  }

  photo(r: PhotoResult): void {
    const f = this.q('.flash')
    f.classList.remove('go'); void (f as HTMLElement).offsetWidth; f.classList.add('go')
    const card = this.q('.photo-card')
    card.querySelector('img')!.src = r.thumb
    card.querySelector('b')!.textContent = r.species ? (r.isNew ? `New species: ${r.species.name}` : r.species.name) : 'No wildlife in frame'
    card.querySelector('span')!.textContent = r.species ? `Photo quality ${Math.round(r.score * 100)}%${r.xp ? `  ·  +${r.xp} XP` : ''}` : 'Get closer or zoom in, and centre the animal'
    card.classList.remove('show'); void (card as HTMLElement).offsetWidth; card.classList.add('show')
  }

  // ─── screens content ────────────────────────────────────────────────────
  private renderTitle(): void {
    const d = this.save.data
    const level = levelForXp(d.xp)
    const species = Object.values(d.journal).filter(j => j.photos > 0 || j.observed).length
    const done = BIOMES.filter(b => d.progress[b.id].done).length
    this.q('.title-stats').innerHTML = `<div><b>${level}</b><small>Level</small></div><div><b>${fmt(d.credits)}</b><small>Credits</small></div><div><b>${species}/${SPECIES.length}</b><small>Species</small></div><div><b>${done}/4</b><small>Expeditions</small></div>`
    this.q('[data-action="play"]').textContent = d.xp > 0 ? 'Continue expedition' : 'Start expedition'
  }

  private renderRegions(): void {
    const d = this.save.data
    const level = levelForXp(d.xp)
    this.q('.region-grid').innerHTML = BIOMES.map(b => {
      const open = level >= b.unlockLevel
      const p = d.progress[b.id]
      return `<button class="region-card ${open ? '' : 'locked'} rg-${b.id}" data-pick="biome:${b.id}" ${open ? '' : 'aria-disabled="true"'}>
        <div class="rg-art"></div><div class="rg-body"><h3>${b.name}</h3><p>${b.subtitle}</p><small>${b.description}</small>
        <div class="rg-foot">${open ? `${p.done ? 'Completed ✓ · ' : ''}Checkpoint ${p.next}/10 · Camps ${p.camps.length}/3` : `${ICON.lock} Unlocks at level ${b.unlockLevel}`}</div></div></button>`
    }).join('')
  }

  private renderCamp(): void {
    this.q('.camp-name').textContent = this.camp?.name ?? 'Camp'
    const h = this.game?.sky.hour ?? 12
    this.q('[data-action="rest"]').textContent = h >= 5 && h < 16 ? 'Rest until dusk' : 'Rest until dawn'
  }

  private renderMap(): void {
    const g = this.game
    if (!g?.world) return
    if (this.screen !== 'map') return
    const cur = g.world.biome
    if (!BIOMES.some(b => b.id === this.regionTab) || this.regionTab !== cur) this.regionTab = this.regionTab ?? cur
    const level = g.level
    this.q('.region-tabs').innerHTML = BIOMES.map(b => `<button class="tab ${b.id === cur ? 'is-on' : ''} ${level >= b.unlockLevel ? '' : 'locked'}" data-pick="biome:${b.id}" title="${b.name}">${b.name.split(' ')[0]}${level >= b.unlockLevel ? '' : ` ${ICON.lock}`}</button>`).join('')
    const info = g.mapInfo()
    const c = this.q<HTMLCanvasElement>('.map-wrap canvas')
    const ctx = c.getContext('2d')!
    ctx.drawImage(info.canvas, 0, 0, c.width, c.height)
    ctx.strokeStyle = 'rgba(255,255,255,0.08)'
    for (let i = 1; i < 8; i++) { ctx.beginPath(); ctx.moveTo((i * c.width) / 8, 0); ctx.lineTo((i * c.width) / 8, c.height); ctx.moveTo(0, (i * c.height) / 8); ctx.lineTo(c.width, (i * c.height) / 8); ctx.stroke() }
    info.checkpoints.forEach((cp, i) => {
      ctx.fillStyle = cp.done ? '#9a968c' : info.next && cp.x === info.next.x ? '#ffb347' : 'rgba(255,200,120,0.8)'
      ctx.beginPath(); ctx.arc(cp.x * c.width, cp.z * c.height, info.next && cp.x === info.next.x ? 11 : 8, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = '#16120c'; ctx.font = 'bold 10px ManusCC0, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText(String(i + 1), cp.x * c.width, cp.z * c.height + 0.5)
    })
    for (const v of info.vehicles) { ctx.fillStyle = '#e9e4da'; ctx.beginPath(); ctx.arc(v.x * c.width, v.z * c.height, 4, 0, Math.PI * 2); ctx.fill() }
    ctx.save()
    ctx.translate(info.player.x * c.width, info.player.z * c.height)
    ctx.rotate(Math.PI - info.player.yaw)
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 2
    ctx.beginPath(); ctx.moveTo(0, -12); ctx.lineTo(8, 9); ctx.lineTo(0, 4); ctx.lineTo(-8, 9); ctx.closePath(); ctx.fill(); ctx.stroke()
    ctx.restore()
    this.q('.map-pins').innerHTML = info.camps.map(cp => `<button class="camp-pin ${cp.found ? 'found' : ''}" style="left:${cp.x * 100}%;top:${cp.z * 100}%" ${cp.found ? `data-pick="travel:${cp.id}:${cur}"` : 'disabled'} title="${cp.name}">${ICON.pin}<span>${cp.name}${cp.found ? '' : ' (undiscovered)'}</span></button>`).join('')
    const d = this.save.data
    const p = d.progress[cur]
    this.q('.map-side').innerHTML = `<h3>${BIOMES.find(b => b.id === cur)!.name}</h3>
      <p>${BIOMES.find(b => b.id === cur)!.description}</p>
      <ul class="legend"><li><i class="lg cp"></i>Next checkpoint (${p.next + 1}/10)</li><li><i class="lg camp"></i>Camp: click a discovered camp to fast travel</li><li><i class="lg veh"></i>Your vehicles</li><li><i class="lg me"></i>You</li></ul>
      <p class="muted">Select another region above to travel to its Base Camp.</p>`
  }

  private renderJournal(): void {
    const d = this.save.data
    const found = SPECIES.filter(s => d.journal[s.id] && (d.journal[s.id].photos > 0 || d.journal[s.id].observed)).length
    this.q('.journal-count').textContent = `${found} of ${SPECIES.length} species discovered`
    this.q('.journal-grid').innerHTML = BIOMES.map(b => `<h3 class="jr-region">${b.name}</h3>` + SPECIES.filter(s => s.biome === b.id).map(s => {
      const j = d.journal[s.id]
      const known = j && (j.photos > 0 || j.observed)
      return `<article class="jr-card ${known ? '' : 'unknown'}">
        <div class="jr-img">${j?.thumb ? `<img src="${j.thumb}" alt="">` : `<span>${known ? 'Observed, no photo yet' : '?'}</span>`}</div>
        <div class="jr-body"><b>${known ? s.name : 'Undiscovered species'}</b><i>${known ? s.latin : b.name}</i>
        <p>${known ? s.fact : 'Find, observe and photograph this animal to add it to your journal.'}</p>
        <small>${known ? `${j.photos} photo${j.photos === 1 ? '' : 's'} · best ${Math.round(j.best * 100)}%${j.observed ? ' · observed' : ''}` : ''}</small></div></article>`
    }).join('')).join('')
  }

  private renderGarage(): void {
    const g = this.game
    if (!g) return
    const d = this.save.data
    const level = g.level
    const vid = g.garageVehicle
    const def = vehicleById(vid)
    const owned = d.owned.includes(vid)
    const cfg = d.configs[vid]
    this.q('.sr-credits').textContent = fmt(d.credits)
    this.q('.vehicle-tabs').innerHTML = VEHICLES.map(v => `<button class="tab ${v.id === vid ? 'is-on' : ''}" data-pick="vehicle:${v.id}">${v.name.split(' ')[0]}${d.owned.includes(v.id) ? (d.vehicle === v.id ? ' ✓' : '') : ` ${ICON.lock}`}</button>`).join('')
    const up = cfg.upgrades
    const previewing = owned && this.garageTab === 'upgrades'
    const stat = (label: string, v: number, next?: number) => {
      const w = Math.round(Math.min(1, v) * 100)
      const nw = next !== undefined && previewing ? Math.round(Math.min(1, next) * 100) : w
      const delta = nw > w ? `<em>+${nw - w}</em>` : ''
      return `<div class="stat"><span>${label}</span><i><u style="width:${nw}%"></u><b style="width:${w}%"></b></i>${delta}</div>`
    }
    const nx = (k: UpgradeId) => Math.min(up[k] + 1, UPGRADES.find(u => u.id === k)!.levels.length - 1)
    let action = ''
    if (!owned) action = level < def.unlockLevel ? `<button class="btn" disabled>${ICON.lock} Unlocks at level ${def.unlockLevel}</button>` : `<button class="btn primary" data-pick="buy">Buy for ${fmt(def.price)} cr</button>`
    else action = d.vehicle === vid ? `<button class="btn" data-pick="deliver">Expedition vehicle ✓ · deliver to me</button>` : `<button class="btn primary" data-pick="deliver">Use &amp; deliver to me</button>`
    this.q('.veh-info').innerHTML = `<h3>${def.name}</h3><p class="kind">${def.kind}</p><p>${def.blurb}</p>
      ${stat('Power', (def.power * (1 + up.engine * 0.08)) / 1.6, (def.power * (1 + nx('engine') * 0.08)) / 1.6)}${stat('Top speed', (def.topSpeed * (1 + up.engine * 0.06)) / 60, (def.topSpeed * (1 + nx('engine') * 0.06)) / 60)}
      ${stat('Grip', (def.grip * (1 + up.tires * 0.07)) / 1.45, (def.grip * (1 + nx('tires') * 0.07)) / 1.45)}${stat('Suspension', (def.travel * (1 + up.suspension * 0.12)) / 0.5, (def.travel * (1 + nx('suspension') * 0.12)) / 0.5)}
      ${stat('Wading', (def.wading + (cfg.accessories.includes('snorkel') ? 0.5 : 0)) / 1.6)}${action}`
    const tabs = [['paint', 'Paint'], ['finish', 'Finish'], ['rim', 'Wheels'], ['upgrades', 'Upgrades'], ['acc', 'Accessories']]
    this.q('.garage-tabs').innerHTML = tabs.map(([k, n]) => `<button class="tab ${this.garageTab === k ? 'is-on' : ''}" data-pick="gtab:${k}">${n}</button>`).join('')
    let items = ''
    const dis = owned ? '' : 'disabled'
    const label = (t: string) => `<p class="muted sel-label">${t}</p>`
    const reset = owned ? `<button class="btn small reset" data-pick="reset">Reset look to stock</button>` : ''
    if (this.garageTab === 'paint') items = label(`Paint: <b>${PAINTS.find(p => p.id === cfg.paint)?.name ?? ''}</b>`) + PAINTS.map(p => `<button class="swatch ${cfg.paint === p.id ? 'is-on' : ''}" data-pick="paint:${p.id}" ${dis}><i style="background:${p.color}"></i><span>${p.name}</span></button>`).join('')
    if (this.garageTab === 'finish') items = label(`Finish: <b>${FINISHES.find(f => f.id === cfg.finish)?.name ?? ''}</b>`) + FINISHES.map(f => `<button class="chip ${cfg.finish === f.id ? 'is-on' : ''}" data-pick="finish:${f.id}" ${dis}>${f.name}</button>`).join('')
    if (this.garageTab === 'rim') items = label(`Wheels: <b>${RIMS.find(r => r.id === cfg.rim)?.name ?? ''}</b>`) + RIMS.map(r => `<button class="swatch ${cfg.rim === r.id ? 'is-on' : ''}" data-pick="rim:${r.id}" ${dis}><i style="background:${r.color}"></i><span>${r.name}</span></button>`).join('')
    if (this.garageTab === 'upgrades') items = UPGRADES.map(u => {
      const l = up[u.id]
      const max = l >= u.levels.length - 1
      return `<div class="upg"><div><b>${u.name}</b><small>${u.levels[l]}${max ? ' (max)' : ` → ${u.levels[l + 1]}`}</small><div class="pips">${u.levels.map((_, i) => `<i class="${i <= l ? 'on' : ''}"></i>`).join('')}</div></div>
        ${max ? '' : `<button class="btn small ${d.credits < u.prices[l + 1] ? 'poor' : 'primary'}" data-pick="upgrade:${u.id}" ${dis}>${fmt(u.prices[l + 1])} cr</button>`}</div>`
    }).join('')
    if (this.garageTab === 'acc') items = ACCESSORIES.map(a => {
      const has = cfg.accessories.includes(a.id)
      return `<div class="upg"><div><b>${a.name}</b><small>${a.desc}</small></div><button class="btn small ${has ? 'is-on' : d.credits < a.price ? 'poor' : ''}" data-pick="acc:${a.id}" ${dis}>${has ? 'Remove' : `${fmt(a.price)} cr`}</button></div>`
    }).join('')
    this.q('.garage-items').innerHTML = (owned ? '' : '<p class="muted">Buy this vehicle to customise it.</p>') + items + (this.garageTab === 'paint' || this.garageTab === 'finish' || this.garageTab === 'rim' ? reset : '')
  }

  private renderWardrobe(): void {
    const g = this.game
    if (!g) return
    const d = this.save.data
    const ctx = g.unlockCtx
    const tabs: [string, string][] = [...SLOT_ORDER.map(s => [s, WARDROBE[s].name] as [string, string]), ['outfits', 'Outfits']]
    this.q('.wardrobe-tabs').innerHTML = tabs.map(([k, n]) => `<button class="tab ${this.wardrobeTab === k ? 'is-on' : ''}" data-pick="wtab:${k}">${n}</button>`).join('')
    let html = ''
    if (this.wardrobeTab === 'outfits') {
      html = OUTFIT_PRESETS.map(p => {
        const open = isUnlocked(p.unlock, ctx)
        return `<button class="outfit ${open ? '' : 'locked'}" data-pick="preset:${p.id}"><b>${p.name}</b><small>${open ? 'Expedition outfit' : `${ICON.lock} ${unlockText(p.unlock)}`}</small></button>`
      }).join('')
    } else {
      const slot = this.wardrobeTab
      html = WARDROBE[slot].items.map(it => {
        const open = isUnlocked(it.unlock, ctx)
        const on = d.outfit[slot] === it.id
        return `<button class="swatch ${on ? 'is-on' : ''} ${open ? '' : 'locked'}" data-pick="item:${slot}:${it.id}"><i style="background:${it.color ?? '#555'}">${it.color ? '' : it.style === 'none' ? '–' : '◆'}</i><span>${it.name}${open ? '' : `<small>${ICON.lock} ${unlockText(it.unlock)}</small>`}</span></button>`
      }).join('')
    }
    this.q('.wardrobe-items').innerHTML = html
  }

  // ─── helpers ────────────────────────────────────────────────────────────
  private q<T extends HTMLElement = HTMLElement>(sel: string): T {
    return this.root.querySelector<T>(sel)!
  }
}
