import './styles/main.css'
import { Audio } from './engine/audio'
import { Input } from './engine/input'
import { GameLoop } from './engine/loop'
import { SAVE_KEY, SaveStore, type SaveData } from './engine/save'
import type { Game } from './game/game'
import { TouchControls } from './ui/touch'
import { Ui } from './ui/ui'

async function boot(): Promise<void> {
  const canvas = document.querySelector<HTMLCanvasElement>('#game')!
  const firstRun = safeGet(SAVE_KEY) === null
  const save = new SaveStore()
  const input = new Input(canvas)
  const audio = new Audio()
  let game: Game | undefined
  let lockLostAt = 0
  let booted = false

  const applySettings = (d: SaveData) => {
    input.sensitivity = d.sensitivity
    input.invertY = d.invertY
    audio.setVolumes(d.musicVolume, d.sfxVolume, d.muted)
    if (game) game.reducedMotion = d.reducedMotion
  }
  const enterPlay = () => {
    ui.show('hud')
    loop.resetAccumulator()
    input.lockPointer()
  }
  const startRun = () => {
    if (!game) return
    audio.unlock()
    audio.startMusic()
    game.start()
    enterPlay()
  }
  const pause = () => {
    if (game?.mode !== 'playing') return
    game.pause()
    ui.show('pause')
    input.unlockPointer()
  }
  const resume = () => {
    if (!game) return
    if (game.mode === 'paused' || game.mode === 'menu') game.resume()
    if (game.mode === 'playing') enterPlay()
  }
  const ui = new Ui(save, audio, input, {
    play: startRun,
    resume,
    quit: () => {
      save.flush?.()
      game?.toTitle()
      ui.show('title')
      input.unlockPointer()
    },
    settings: patch => {
      const qualityChanged = patch.quality !== undefined && patch.quality !== save.data.quality
      save.update(patch)
      applySettings(save.data)
      if (qualityChanged) game?.setQuality(save.data.quality)
    },
    menuOpened: () => {
      game?.openMenu()
      input.unlockPointer()
    },
  })
  ui.show('boot')
  applySettings(save.data)

  ui.setBootProgress(0.04, 'Loading engine')
  const [{ Game }, { Renderer, suggestQuality }] = await Promise.all([
    import('./game/game'),
    import('./engine/renderer'),
    document.fonts.ready,
  ])
  if (firstRun) {
    save.update({ quality: suggestQuality() })
    ui.refreshSettings()
  }
  const renderer = new Renderer(canvas, save.data.quality)
  game = new Game(renderer, input, audio, save, {
    toast: (text, kind) => ui.toast(text, kind),
    reward: (title, xp, credits) => ui.reward(title, xp, credits),
    banner: (title, sub) => ui.banner(title, sub),
    levelUp: (level, unlocks) => ui.levelUp(level, unlocks),
    photo: r => ui.photo(r),
    camp: c => {
      ui.openCamp(c)
    },
    menu: kind => ui.openOverlay(kind),
    loading: (text, p) => {
      if (!booted) ui.setBootProgress(0.1 + p * 0.9, text)
      else {
        if (ui.screen !== 'loading') ui.show('loading')
        ui.setBootProgress(p, text)
      }
    },
  })
  game.reducedMotion = save.data.reducedMotion
  ui.game = game
  await game.init()
  booted = true

  if (import.meta.env.DEV) {
    const [{ registerGameTuning }, { tuning }] = await Promise.all([
      import('../scripts/manus-tuning/adapter.js'), import('./game/tuning'),
    ])
    await registerGameTuning(tuning)
  }

  const g = game
  const loop = new GameLoop({
    beforeFrame: frameSeconds => input.update(frameSeconds),
    step: dt => g.step(dt),
    render: (alpha, frameSeconds) => {
      if (input.consume('pause') && performance.now() - lockLostAt > 300) {
        if (g.mode === 'playing') pause()
        else if (g.mode === 'paused' && ui.screen === 'pause') resume()
      }
      loop.paused = g.mode !== 'playing'
      g.render(alpha, frameSeconds)
      if (g.mode === 'playing') {
        if (ui.screen === 'loading') ui.show('hud')
        ui.updateHud(g.hud())
      }
      input.endFrame()
    },
  })
  loop.start()

  document.addEventListener('pointerlockchange', () => {
    // Browsers release pointer lock on Escape without delivering the key: treat that as pause.
    if (!document.pointerLockElement && g.mode === 'playing' && input.method === 'keyboard') {
      lockLostAt = performance.now()
      pause()
    }
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { pause(); save.flush?.() }
  })
  window.addEventListener('beforeunload', () => save.flush?.())
  window.addEventListener('game:pause', pause)
  canvas.addEventListener('click', () => {
    if (g.mode === 'playing') input.lockPointer()
  })

  // Garage / wardrobe: drag to orbit, wheel to zoom.
  let drag: { x: number; y: number } | null = null
  canvas.addEventListener('pointerdown', e => {
    if (g.showroomKind && e.pointerType !== 'touch') drag = { x: e.clientX, y: e.clientY }
  })
  window.addEventListener('pointermove', e => {
    if (!drag || !g.showroomKind) return
    g.showroom.drag(e.clientX - drag.x, e.clientY - drag.y)
    drag = { x: e.clientX, y: e.clientY }
  })
  window.addEventListener('pointerup', () => { drag = null })
  canvas.addEventListener('wheel', e => {
    if (!g.showroomKind) return
    g.showroom.wheel(Math.sign(e.deltaY))
    input.takeZoom()
  }, { passive: true })

  new TouchControls(document.getElementById('ui')!, input, () => g.mode === 'playing', () => (g.showroomKind ? g.showroom : null))
  ui.show('title')

  // Debug/test hook (read-only use): smoke tests inspect state through it.
  ;(window as unknown as { __game: unknown }).__game = { game: g, ui, input, save }
}

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

boot().catch(err => {
  console.error(err)
  const el = document.getElementById('ui')
  if (el) el.innerHTML = `<div class="fatal">Failed to start: ${String((err as Error)?.message ?? err).replace(/[<>&]/g, '')}</div>`
})
