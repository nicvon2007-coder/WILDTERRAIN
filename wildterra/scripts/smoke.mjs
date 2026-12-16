// End-to-end smoke test. Requires a build in dist/ (`pnpm build`).
// Serves dist/ with the asset-aware preview config, boots the game in headless Chromium and walks
// the core loop: title font, play, walking, F enter/drive/exit, camera cycle, photo mode,
// journal, pause/settings, garage and wardrobe. Fails on console errors. Screenshots go to ./shots/.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { chromium } from 'playwright'

const port = 4300 + Math.floor(Math.random() * 500)
const url = `http://127.0.0.1:${port}/`
const out = process.env.SHOTS_DIR ?? 'shots'
mkdirSync(out, { recursive: true })
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--config', 'scripts/manus-game-assets/vite.config.mjs', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore' })
let browser
const guard = setTimeout(() => fail("timed out"), 900_000)
function cleanup() { clearTimeout(guard); try { server.kill('SIGTERM') } catch {} }
async function fail(msg) {
  console.error(`smoke: FAIL - ${msg}`)
  await browser?.close().catch(() => {})
  cleanup()
  process.exit(1)
}
function check(cond, msg) { if (!cond) throw new Error(msg) }
async function waitForServer() {
  for (let i = 0; i < 80; i += 1) {
    try { if ((await fetch(url)).ok) return } catch {}
    await new Promise(r => setTimeout(r, 250))
  }
  throw new Error('preview server did not start')
}

try {
  await waitForServer()
  browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } })
  const errors = []
  page.on('console', m => m.type() === 'error' && errors.push(m.text()))
  page.on('pageerror', e => errors.push(String(e)))
  page.on('response', r => r.status() >= 400 && errors.push(`HTTP ${r.status()} ${r.url()}`))
  await page.addInitScript(() => { if (!localStorage.getItem('wildterrain.save')) localStorage.setItem('wildterrain.save', JSON.stringify({ version: 2, quality: 'low' })) })
  await page.goto(url)
  await page.waitForSelector('[data-screen="title"].is-active', { timeout: 120_000 })

  await page.evaluate(async () => {
    await document.fonts.ready
    for (const sel of ['[data-screen="title"] .logo-text', '[data-screen="title"] .tagline']) {
      const family = getComputedStyle(document.querySelector(sel)).fontFamily
      if (!family.replace(/["']/g, '').startsWith('ManusCC0')) throw new Error(`Unexpected game font: ${family}`)
    }
    if (![...document.fonts].some(f => f.family.replace(/["']/g, '') === 'ManusCC0' && f.status === 'loaded')) throw new Error('Bundled font did not load')
  })
  await page.screenshot({ path: `${out}/01-title.png`, timeout: 120_000 })

  const G = fn => page.evaluate(fn)
  const waitFor = (fn, ms, msg) => page.waitForFunction(fn, null, { timeout: ms, polling: 200 }).catch(() => { throw new Error(msg) })
  const rb = () => G(() => window.__game.game.vehicles.find(v => v.def.id === 'ridgeback').phys.speed)

  await page.click('[data-screen="title"] [data-action="play"]')
  await waitFor(() => window.__game?.ui.screen === 'hud' && window.__game.game.world, 180_000, 'never reached the HUD')
  await page.waitForTimeout(1500)

  const pos = () => G(() => { const p = window.__game.game.player.pos; return [p.x, p.z] })
  const p0 = await pos()
  await page.keyboard.down('KeyW'); await page.waitForTimeout(2500); await page.keyboard.up('KeyW')
  const p1 = await pos()
  check(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 0.5, 'player did not walk')
  await page.screenshot({ path: `${out}/02-walk.png`, timeout: 120_000 })

  const placeAtDoor = () => G(() => {
    const g = window.__game.game
    const v = g.vehicles.find(v => v.def.id === 'ridgeback')
    const d = g.player.doorPoint(v, g.player.pos.clone())
    g.player.place(g.world.data, d.x + 1.2, d.z + 1.2, g.player.yaw)
  })
  await placeAtDoor(); await page.waitForTimeout(800); await placeAtDoor(); await page.waitForTimeout(800)
  await page.keyboard.press('KeyF')
  await waitFor(() => window.__game.game.player.mode === 'drive', 40_000, 'did not enter the vehicle')
  await page.waitForTimeout(800)

  await page.keyboard.down('KeyW'); await page.waitForTimeout(3000)
  const speed = await rb()
  await page.keyboard.up('KeyW')
  check(speed > 0.5, `vehicle did not accelerate (speed ${speed})`)
  await page.screenshot({ path: `${out}/03-drive.png`, timeout: 120_000 })

  const cams = new Set()
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press('KeyC'); await page.waitForTimeout(600)
    cams.add(await G(() => window.__game.game.cam.vehicleCam))
    if (i === 2) await page.screenshot({ path: `${out}/04-camera.png`, timeout: 120_000 })
  }
  check(cams.size >= 4, `camera mode did not cycle (${[...cams]})`)

  await page.keyboard.down('Space')
  await waitFor(() => Math.abs(window.__game.game.vehicles.find(v => v.def.id === 'ridgeback').phys.speed) < 1.5, 30_000, 'vehicle did not stop')
  await page.keyboard.up('Space')
  await page.keyboard.press('KeyF')
  await waitFor(() => window.__game.game.player.mode === 'foot', 40_000, 'did not exit the vehicle')
  await page.waitForTimeout(800)

  await page.keyboard.press('KeyQ')
  await waitFor(() => window.__game.game.photo === true, 10_000, 'photo mode did not open')
  await page.screenshot({ path: `${out}/05-photo.png`, timeout: 120_000 })
  await page.keyboard.press('KeyE'); await page.waitForTimeout(1200)
  await page.keyboard.press('KeyQ')
  await waitFor(() => window.__game.game.photo === false, 10_000, 'photo mode did not close')

  await page.keyboard.press('KeyJ')
  await waitFor(() => window.__game.ui.screen === 'journal', 10_000, 'journal did not open')
  await page.screenshot({ path: `${out}/06-journal.png`, timeout: 120_000 })
  await page.keyboard.press('KeyJ')
  await waitFor(() => window.__game.ui.screen === 'hud', 10_000, 'journal did not close')

  await page.keyboard.press('KeyP')
  await waitFor(() => window.__game.ui.screen === 'pause', 10_000, 'pause did not open')
  await page.click('[data-screen="pause"] [data-action="settings"]')
  await waitFor(() => window.__game.ui.screen === 'settings', 10_000, 'settings did not open')
  await page.screenshot({ path: `${out}/07-settings.png`, timeout: 120_000 })
  await G(() => window.__game.ui.back())
  await waitFor(() => window.__game.ui.screen === 'pause', 10_000, 'settings back failed')

  await page.click('[data-screen="pause"] [data-action="garage"]')
  await waitFor(() => window.__game.ui.screen === 'garage', 30_000, 'garage did not open')
  await page.waitForTimeout(2000)
  await page.screenshot({ path: `${out}/08-garage.png`, timeout: 120_000 })
  await G(() => window.__game.ui.back())
  await page.waitForTimeout(800)
  if (await G(() => window.__game.ui.screen) !== 'pause') await page.keyboard.press('KeyP')
  await waitFor(() => window.__game.ui.screen === 'pause', 10_000, 'did not return to pause')
  await page.click('[data-screen="pause"] [data-action="wardrobe"]')
  await waitFor(() => window.__game.ui.screen === 'wardrobe', 30_000, 'wardrobe did not open')
  await page.waitForTimeout(2000)
  await page.screenshot({ path: `${out}/09-wardrobe.png`, timeout: 120_000 })

  const real = errors.filter(e => !/AudioContext|autoplay/i.test(e))
  check(real.length === 0, `console errors:\n  ${real.join('\n  ')}`)
  console.log(`smoke: OK (cameras: ${[...cams].join(', ')}) - screenshots in ${out}/`)
  await browser.close()
  cleanup()
  process.exit(0)
} catch (e) {
  await fail(e?.message ?? String(e))
}
