import * as THREE from 'three'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { Assets } from '../engine/assets'
import type { Audio, StepSurface } from '../engine/audio'
import type { Input } from '../engine/input'
import type { Renderer } from '../engine/renderer'
import type { Quality, SaveStore } from '../engine/save'
import { ASSET, type AssetKey } from './assetTable'
import { CameraRig, VEHICLE_CAM_NAMES } from './camera'
import { CharacterRig, prepareCharacter, type CharacterSource } from './character'
import { CONFIG } from './config'
import {
  ACCESSORIES, BIOMES, CHECKPOINTS_PER_BIOME, OUTFIT_PRESETS, REWARDS, SPECIES, UPGRADES, VEHICLES, WARDROBE, biomeById,
  isUnlocked, levelForXp, levelProgress, photoScore, unlockText, vehicleById,
  defaultVehicleConfig, type AccessoryId, type BiomeId, type Finish, type ModelId, type Outfit, type SlotId, type SpeciesDef, type UnlockContext, type UpgradeId, type VehicleId,
} from './data'
import { angleDiff, clamp, damp, lerp } from './noise'
import { Player, type VehicleEntity } from './player'
import { GroundCover, Scatter, propFromGltf, type PropModel } from './scatter'
import { Showroom } from './showroom'
import { Sky } from './sky'
import { HALF, TerrainData, WORLD, type Camp } from './terrain'
import { TerrainTextures, TerrainView } from './terrainView'
import { VehiclePhysics, VehicleVisual } from './vehicle'
import { Wildlife, type Animal } from './wildlife'

export type GameMode = 'boot' | 'title' | 'loading' | 'playing' | 'paused' | 'menu'
export type ShowroomKind = 'garage' | 'wardrobe' | null
export type PhotoResult = { species: SpeciesDef | null; score: number; isNew: boolean; thumb: string; xp: number; credits: number }
export type GameHooks = {
  toast(text: string, kind?: 'info' | 'reward' | 'warn'): void
  reward(title: string, xp: number, credits: number): void
  banner(title: string, sub: string): void
  levelUp(level: number, unlocks: string[]): void
  photo(result: PhotoResult): void
  camp(camp: Camp): void
  menu(kind: 'map' | 'journal'): void
  loading(text: string, progress: number): void
}
export type HudState = {
  mode: 'foot' | 'vehicle' | 'transition'
  speed: number; gear: string; rpm: number; low: boolean; lights: boolean; flooded: boolean; wading: number
  objective: string; distance: number; checkpoint: number; total: number
  level: number; xpInto: number; xpSpan: number; credits: number
  prompt: string; promptKey: string; heading: number; weather: string; temp: number; clock: string; biome: string
  photo: boolean; photoFov: number; hint: string; vehicleName: string; cam: string
}

type World = {
  biome: BiomeId
  data: TerrainData
  view: TerrainView
  scatter: Scatter
  ground: GroundCover
  wildlife: Wildlife
  beam: THREE.Group
  campBeams: Map<string, THREE.Mesh>
}

const VEHICLE_KEYS: Record<VehicleId, AssetKey> = { ridgeback: 'vehicles/ridgeback', trailcat: 'vehicles/trailcat', nomad: 'vehicles/nomad', atlas: 'vehicles/atlas' }
const PROP_KEYS = { pine: 'props/pine', acacia: 'props/acacia', jungletree: 'props/jungletree', rock: 'props/rock', camp: 'props/camp' } as const

function beamMaterial(color: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    uniforms: { uColor: { value: new THREE.Color(color) }, uTime: { value: 0 }, uFade: { value: 1 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `varying vec2 vUv; uniform vec3 uColor; uniform float uTime, uFade;
      void main(){
        float a = pow(1.0 - vUv.y, 1.6) * (0.55 + 0.45 * sin(vUv.y * 40.0 - uTime * 3.0) * 0.5 + 0.25);
        a *= 0.6 + 0.4 * pow(abs(sin(vUv.x * 3.14159)), 0.5);
        gl_FragColor = vec4(uColor * a * 1.6, a * uFade);
      }`,
  })
}

/**
 * The expedition: owns the persistent scene (sky, vehicles, explorer, camera) and the current
 * region (terrain, scatter, wildlife). Fixed-step `step()` runs gameplay; `render()` animates.
 */
export class Game {
  mode: GameMode = 'boot'
  readonly scene = new THREE.Scene()
  readonly cam: CameraRig
  readonly assets = new Assets()
  sky!: Sky
  world: World | null = null
  vehicles: VehicleEntity[] = []
  player!: Player
  private charSrc!: CharacterSource
  private textures!: TerrainTextures
  private props: Partial<Record<keyof typeof PROP_KEYS, PropModel>> = {}
  private vehicleGltf = new Map<VehicleId, GLTF>()
  private animalGltf = new Map<ModelId, GLTF>()
  showroom!: Showroom
  showroomKind: ShowroomKind = null
  garageVehicle: VehicleId = 'ridgeback'
  private garagePreview = new Map<VehicleId, VehicleVisual>()
  private wardrobeRig?: CharacterRig
  photo = false
  private shutterPending = false
  private photoCooldown = new Map<string, number>()
  private observe = new Map<string, number>()
  lightsOn = false
  reducedMotion = false
  private time = 0
  private saveTimer = 0
  private ambTimer = 0
  private riverLevel = 0
  private titleT = 0
  private warnTimer = 0
  private hintText = ''
  private hintTimer = 0
  private tmp = { p: new THREE.Vector3(), q: new THREE.Quaternion(), v: new THREE.Vector3(), w: new THREE.Vector3() }
  private snapCanvas = document.createElement('canvas')
  private quality: Quality

  constructor(readonly renderer: Renderer, readonly input: Input, readonly audio: Audio, readonly save: SaveStore, private hooks: GameHooks) {
    this.cam = new CameraRig(innerWidth / innerHeight)
    this.quality = save.data.quality
    this.snapCanvas.width = 240
    this.snapCanvas.height = 150
  }

  get active(): VehicleEntity | null { return this.player?.mode === 'drive' ? this.player.vehicle : null }
  get level(): number { return levelForXp(this.save.data.xp) }
  get unlockCtx(): UnlockContext {
    const d = this.save.data
    return { level: this.level, species: Object.values(d.journal).filter(j => j.photos > 0).length, completed: BIOMES.filter(b => d.progress[b.id].done).map(b => b.id) }
  }

  // ------------------------------------------------------------------ loading
  async init(): Promise<void> {
    const url = (k: AssetKey) => ASSET[k]
    let done = 0
    const jobs: Promise<unknown>[] = []
    const track = <T>(p: Promise<T>, total: number): Promise<T> => p.then(v => { done++; this.hooks.loading('Loading expedition assets', done / total); return v })
    const TOTAL = 2 + VEHICLES.length + Object.keys(PROP_KEYS).length + 1
    const [a, b] = await Promise.all([
      track(this.assets.gltf(url('character/explorer_anim_a')), TOTAL),
      track(this.assets.gltf(url('character/explorer_anim_b')), TOTAL),
      ...VEHICLES.map(v => track(this.assets.gltf(url(VEHICLE_KEYS[v.id])).then(g => this.vehicleGltf.set(v.id, g)), TOTAL)),
      ...Object.entries(PROP_KEYS).map(([k, key]) => track(this.assets.gltf(url(key)).then(g => { this.props[k as keyof typeof PROP_KEYS] = propFromGltf(g.scene) }), TOTAL)),
      track(this.audio.loadSet(Object.fromEntries(Object.entries(ASSET).filter(([k]) => k.startsWith('audio/')).map(([k, v]) => [k.slice(6), v]))), TOTAL),
    ]) as unknown as [GLTF, GLTF]
    void jobs
    this.charSrc = prepareCharacter(a, b)
    this.textures = new TerrainTextures()
    this.sky = new Sky(this.scene, this.renderer.gl, this.renderer.shadowMapSize)
    this.sky.rate = CONFIG.vehicle.dayRate
    const rig = new CharacterRig(this.charSrc)
    rig.setOutfit(this.save.data.outfit)
    rig.root.traverse(o => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true } })
    this.player = new Player(rig)
    this.player.onStep = () => this.footstep()
    this.player.onLand = k => { this.audio.play('land'); if (k > 0.5) this.cam.addShake(k * 0.4) }
    this.player.onJump = () => this.audio.play('jump')
    this.player.onDoor = open => this.audio.play(open ? 'door_open' : 'door_close')
    for (const def of VEHICLES) {
      const visual = new VehicleVisual(def, this.vehicleGltf.get(def.id)!.scene, true)
      const cfg = this.save.data.configs[def.id]
      visual.applyConfig(cfg)
      visual.root.traverse(o => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true } })
      const phys = new VehiclePhysics(def, visual.geom, cfg)
      this.vehicles.push({ def, visual, phys, locked: false, lockText: '' })
      this.scene.add(visual.root)
    }
    this.refreshLocks()
    this.showroom = new Showroom(this.renderer.gl)
    await this.loadBiome(this.save.data.biome)
  }

  private refreshLocks(): void {
    const d = this.save.data
    for (const v of this.vehicles) {
      const owned = d.owned.includes(v.def.id)
      v.locked = !owned
      v.lockText = owned ? '' : this.level < v.def.unlockLevel ? `${v.def.name}: unlocks at level ${v.def.unlockLevel}` : `${v.def.name}: purchase in the Garage for ${v.def.price.toLocaleString()} cr`
    }
  }

  async loadBiome(id: BiomeId, campId = 'base'): Promise<void> {
    const prevMode = this.mode
    this.mode = 'loading'
    const b = biomeById(id)
    this.hooks.loading(`Travelling to ${b.name}`, 0.05)
    await new Promise(r => setTimeout(r, 30))
    const models = [...new Set(b.species.map(s => SPECIES.find(x => x.id === s)!.model))]
    await Promise.all(models.filter(m => !this.animalGltf.has(m)).map(m => this.assets.gltf(ASSET[`animals/${m}_walk` as AssetKey]).then(g => this.animalGltf.set(m, g))))
    this.hooks.loading('Shaping terrain', 0.3)
    await new Promise(r => setTimeout(r, 30))
    if (this.world) this.disposeWorld()
    const data = new TerrainData(b)
    this.hooks.loading('Growing forests', 0.6)
    await new Promise(r => setTimeout(r, 30))
    const view = new TerrainView(data, this.textures, this.quality === 'low')
    const scatter = new Scatter(data, this.props, this.renderer.gl, this.quality)
    const ground = new GroundCover(data, this.quality)
    this.hooks.loading('Releasing wildlife', 0.85)
    await new Promise(r => setTimeout(r, 30))
    const wildlife = new Wildlife(data, b, Object.fromEntries(this.animalGltf) as Partial<Record<ModelId, GLTF>>, scatter.colliders, this.quality)
    const beam = new THREE.Group()
    const beamMesh = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 2.6, 160, 32, 1, true), beamMaterial('#ffb347'))
    beamMesh.position.y = 80
    const ring = new THREE.Mesh(new THREE.RingGeometry(7, 8.2, 64), new THREE.MeshBasicMaterial({ color: '#ffc46b', transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }))
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 0.4
    beam.add(beamMesh, ring)
    const campBeams = new Map<string, THREE.Mesh>()
    for (const c of data.camps) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 1.2, 90, 20, 1, true), beamMaterial('#6fd3c7'))
      m.position.set(c.x, data.height(c.x, c.z) + 45, c.z)
      campBeams.set(c.id, m)
      this.scene.add(m)
    }
    this.scene.add(view.group, scatter.group, ground.mesh, wildlife.group, beam)
    this.world = { biome: id, data, view, scatter, ground, wildlife, beam, campBeams }
    this.save.update({ biome: id })
    const d = this.save.data
    this.sky.setBiome(b, d.hour >= 0 && d.biome === id && prevMode !== 'boot' ? d.hour : b.startHour)
    this.placeAtCamp(campId, true)
    this.refreshMarkers()
    this.hooks.loading('Ready', 1)
    this.mode = prevMode === 'boot' ? 'title' : 'playing'
  }

  private disposeWorld(): void {
    const w = this.world!
    w.view.dispose()
    w.scatter.dispose()
    w.ground.dispose()
    w.ground.mesh.removeFromParent()
    w.wildlife.dispose()
    w.beam.removeFromParent()
    for (const m of w.campBeams.values()) m.removeFromParent()
    this.world = null
  }

  /** Put the explorer (and vehicles at base) at a camp. */
  placeAtCamp(campId: string, all: boolean): void {
    const w = this.world!
    const t = w.data
    const camp = t.camps.find(c => c.id === campId) ?? t.camps[0]
    const fx = Math.sin(camp.yaw), fz = Math.cos(camp.yaw)
    const sx = fz, sz = -fx
    if (this.player.mode !== 'foot') this.player.place(t, camp.x, camp.z, camp.yaw)
    const base = t.camps[0]
    const bfx = Math.sin(base.yaw), bfz = Math.cos(base.yaw)
    if (all) {
      this.vehicles.forEach((v, i) => {
        const k = i - 1.5
        v.phys.place(t, base.x + bfx * 17 + bfz * k * 5.6, base.z + bfz * 17 - bfx * k * 5.6, base.yaw)
        v.phys.input.handbrake = true
        v.visual.setDoor(0)
      })
    }
    // The expedition vehicle comes along to every camp.
    const cur = this.vehicles.find(v => v.def.id === this.save.data.vehicle)
    if (cur && campId !== 'base') cur.phys.place(t, camp.x + fx * 14 + sx * 4, camp.z + fz * 14 + sz * 4, camp.yaw)
    this.player.place(t, camp.x + fx * 9, camp.z + fz * 9, camp.yaw)
    this.player.photo = false
    this.photo = false
    this.cam.snap(this.player.pos, camp.yaw)
    w.scatter.update(this.player.pos, true)
    w.ground.update(this.player.pos)
  }

  // ------------------------------------------------------------------ flow
  start(): void {
    if (this.mode === 'title') this.mode = 'playing'
    this.cam.snap(this.player.pos, this.player.yaw)
    const b = biomeById(this.world!.biome)
    this.hooks.banner(b.name, b.subtitle)
    if (!this.save.data.tutorialDone) {
      this.showHint('Walk to your Ridgeback and press F to get in. Follow the GPS to the glowing checkpoint.', 9)
      this.save.update({ tutorialDone: true })
    }
  }
  pause(): void { if (this.mode === 'playing') this.mode = 'paused' }
  resume(): void { if (this.mode === 'paused' || this.mode === 'menu') { this.mode = 'playing'; this.closeShowroom() } }
  openMenu(): void { if (this.mode === 'playing') this.mode = 'menu' }
  toTitle(): void { this.mode = 'title'; this.closeShowroom(); this.audio.stopLoops(); this.audio.setEngine(false, 850, 0) }

  setQuality(q: Quality): void {
    this.quality = q
    this.renderer.applyQuality(q)
  }

  showHint(text: string, seconds = 4): void {
    this.hintText = text
    this.hintTimer = seconds
  }

  // ------------------------------------------------------------------ progression
  addReward(title: string, xp: number, credits: number): void {
    const d = this.save.data
    const before = levelForXp(d.xp)
    this.save.update({ xp: d.xp + xp, credits: d.credits + credits })
    this.hooks.reward(title, xp, credits)
    const after = levelForXp(this.save.data.xp)
    if (after > before) {
      const unlocks: string[] = []
      for (let l = before + 1; l <= after; l++) {
        for (const v of VEHICLES) if (v.unlockLevel === l) unlocks.push(`${v.name} available in the Garage`)
        for (const b of BIOMES) if (b.unlockLevel === l) unlocks.push(`New region: ${b.name}`)
        for (const slot of Object.values(WARDROBE)) for (const it of slot.items) if (it.unlock?.level === l) unlocks.push(`Wardrobe: ${it.name}`)
      }
      this.refreshLocks()
      this.audio.play('levelup')
      this.hooks.levelUp(after, unlocks)
    }
  }

  private reachCheckpoint(): void {
    const w = this.world!
    const d = this.save.data
    const prog = { ...d.progress[w.biome] }
    prog.next++
    this.audio.play('checkpoint')
    if (prog.next >= CHECKPOINTS_PER_BIOME) {
      const first = !prog.done
      prog.done = true
      prog.completions++
      prog.next = 0
      this.save.update({ progress: { ...d.progress, [w.biome]: prog } })
      this.addReward(first ? 'Expedition complete!' : 'Expedition repeated', REWARDS.expedition.xp * (first ? 1 : 0.4), REWARDS.expedition.credits * (first ? 1 : 0.4))
      this.hooks.banner('Expedition complete', `${biomeById(w.biome).name} explored. New outfits unlocked.`)
    } else {
      this.save.update({ progress: { ...d.progress, [w.biome]: prog } })
      this.addReward(`Checkpoint ${prog.next}/${CHECKPOINTS_PER_BIOME}`, REWARDS.checkpoint.xp, REWARDS.checkpoint.credits)
    }
    this.refreshMarkers()
  }

  private refreshMarkers(): void {
    const w = this.world
    if (!w) return
    const n = this.save.data.progress[w.biome].next
    const cp = w.data.checkpoints[n]
    w.beam.position.set(cp.x, w.data.height(cp.x, cp.z), cp.z)
    const found = this.save.data.progress[w.biome].camps
    for (const [id, m] of w.campBeams) m.visible = !found.includes(id)
  }

  private discoverCamp(c: Camp): void {
    const w = this.world!
    const d = this.save.data
    const prog = d.progress[w.biome]
    if (prog.camps.includes(c.id)) return
    this.save.update({ progress: { ...d.progress, [w.biome]: { ...prog, camps: [...prog.camps, c.id] } } })
    this.audio.play('camp')
    this.addReward(`Camp discovered: ${c.name}`, REWARDS.camp.xp, REWARDS.camp.credits)
    this.refreshMarkers()
  }

  // ------------------------------------------------------------------ simulation
  step(dt: number): void {
    if (this.mode !== 'playing' || !this.world) return
    const w = this.world
    const t = w.data
    const inp = this.input
    const p = this.player
    this.time += dt
    if (this.hintTimer > 0) this.hintTimer -= dt
    if (this.warnTimer > 0) this.warnTimer -= dt
    // Global actions.
    if (inp.consume('camera')) {
      const name = this.active ? this.cam.cycleVehicle() : this.cam.cycleFoot()
      this.hooks.toast(name)
    }
    if (inp.consume('map')) { this.hooks.menu('map'); return }
    if (inp.consume('journal')) { this.hooks.menu('journal'); return }
    if (inp.consume('weather')) { this.sky.cycleWeather(); this.hooks.toast(`Weather: ${this.sky.weatherName}`) }
    if (inp.consume('photo') && (p.mode === 'foot' || p.mode === 'drive')) this.togglePhoto()
    if (this.photo && (inp.consume('shutter') || inp.consume('interact'))) this.shutterPending = true
    inp.consume('shutter')
    // Explorer / vehicle.
    if (p.mode === 'foot') {
      if (inp.consume('vehicle')) this.tryEnter()
      else if (inp.consume('interact')) this.interact()
      p.photo = this.photo
      p.stepFoot(dt, {
        x: inp.move.x, y: inp.move.y, sprint: inp.held('sprint'), walk: inp.held('walk'),
        jump: !this.photo && inp.consume('jump'), camYaw: this.cam.yaw,
      }, t, w.scatter.colliders, this.vehicles)
      inp.consume('brake')
    } else if (p.mode === 'enter' || p.mode === 'exit') {
      p.stepSequence(dt, t)
      inp.consume('vehicle'); inp.consume('jump'); inp.consume('interact')
      if ((p.mode as string) === 'drive') this.onEntered()
    } else if (p.mode === 'drive') {
      this.drive(dt)
    }
    // Vehicles.
    const phys = this.vehicles.map(v => v.phys)
    const wet = this.sky.rain
    for (const v of this.vehicles) {
      v.phys.step(dt, t, w.scatter.colliders, wet, phys)
      if (v.phys.impact > 6 && v === this.active) { this.audio.play('impact'); this.cam.addShake(clamp(v.phys.impact / 20, 0.2, 1)) }
    }
    // Checkpoints and camps.
    const pos = this.active ? this.active.phys.pos : p.pos
    const cp = t.checkpoints[this.save.data.progress[w.biome].next]
    if (cp && Math.hypot(pos.x - cp.x, pos.z - cp.z) < 9.5) this.reachCheckpoint()
    for (const c of t.camps) if (Math.hypot(pos.x - c.x, pos.z - c.z) < 26) this.discoverCamp(c)
    this.saveTimer += dt
    if (this.saveTimer > 15) { this.saveTimer = 0; this.save.update({ hour: this.sky.hour }) }
  }

  private togglePhoto(): void {
    this.photo = !this.photo
    this.cam.photoFov = 50
    if (this.photo) {
      this.cam.pitch = 0.05
      this.showHint(this.input.method === 'touch' ? 'Tap the shutter to photograph wildlife. Pinch or use the zoom slider.' : 'Click or press E to take a photo. Mouse wheel zooms. Q to exit.', 5)
    }
  }

  private tryEnter(): void {
    const near = this.player.nearestVehicle(this.vehicles)
    if (!near) return
    if (near.v.locked) { this.audio.play('error'); this.hooks.toast(near.v.lockText, 'warn'); return }
    this.photo = false
    this.player.beginEnter(near.v)
  }

  private onEntered(): void {
    const v = this.active!
    v.phys.wake()
    v.phys.input.handbrake = false
    if (this.sky.night > 0.5) this.lightsOn = true
    if (this.save.data.vehicle !== v.def.id) this.save.update({ vehicle: v.def.id })
    this.hooks.toast(`${v.def.name}: ${VEHICLE_CAM_NAMES[this.cam.vehicleCam]}  ·  C changes view`)
  }

  private nearestCamp(r: number): Camp | null {
    const w = this.world!
    let best: Camp | null = null, bd = r
    for (const c of w.data.camps) {
      const d = Math.hypot(this.player.pos.x - c.x, this.player.pos.z - c.z)
      if (d < bd) { bd = d; best = c }
    }
    return best
  }

  private interact(): void {
    const camp = this.nearestCamp(16)
    if (camp) {
      this.player.interactT = 0.7
      window.setTimeout(() => { if (this.mode === 'playing') this.hooks.camp(camp) }, 550)
      return
    }
    // Inspect the ground: tracks, plants, rocks; also a small observation interaction.
    this.player.interactT = 1.1
    const a = this.nearestAnimal(this.player.pos, 120)
    if (a) this.showHint(`${a.def.name} nearby (${Math.round(a.pos.distanceTo(this.player.pos))} m). ${a.def.fact}`, 6)
    else {
      const s = this.world!.data.surface(this.player.pos.x, this.player.pos.z)
      this.showHint(`Surface: ${s}. ${s === 'mud' ? 'Engage 4L (X) for deep mud.' : s === 'snow' ? 'Snow reduces grip: brake early.' : s === 'sand' ? 'Keep momentum on soft sand.' : 'Good traction here.'}`, 4)
    }
  }

  private nearestAnimal(pos: THREE.Vector3, r: number): Animal | null {
    let best: Animal | null = null, bd = r
    for (const a of this.world!.wildlife.animals) {
      const d = a.pos.distanceTo(pos)
      if (d < bd) { bd = d; best = a }
    }
    return best
  }

  private drive(_dt: number): void {
    const v = this.active!
    const inp = this.input
    const ph = v.phys
    if (inp.consume('vehicle') || (!this.photo && inp.consume('interact'))) {
      if (Math.abs(ph.speed) < 2.2) {
        ph.input.throttle = 0
        ph.input.brake = 0
        ph.input.handbrake = true
        this.photo = false
        this.player.beginExit()
        return
      }
      this.hooks.toast('Slow down to exit the vehicle', 'warn')
    }
    if (inp.consume('lowRange')) { ph.lowRange = !ph.lowRange; this.audio.play('gear'); this.hooks.toast(ph.lowRange ? '4L engaged: low range for crawling' : '4H: high range') }
    if (inp.consume('lights')) { this.lightsOn = !this.lightsOn; this.audio.play('ui') }
    if (inp.consume('recover')) {
      if (ph.upsideTime > 0.5 || Math.abs(ph.speed) < 1.5) { ph.recover(this.world!.data); this.hooks.toast('Vehicle recovered') }
    }
    let fwd = clamp(inp.move.y + inp.triggers.right - inp.triggers.left, -1, 1)
    if (this.photo) fwd = 0
    const throttle = Math.max(0, ph.reverse ? -fwd : fwd)
    const brake = Math.max(0, ph.reverse ? fwd : -fwd)
    ph.input.throttle = throttle
    ph.input.brake = brake
    ph.input.steer = this.photo ? 0 : -inp.move.x
    ph.input.handbrake = inp.held('brake')
    inp.consume('jump')
    if (throttle > 0 || brake > 0) ph.wake()
  }

  private footstep(): void {
    const w = this.world!
    const p = this.player
    const s: StepSurface = p.wading > 0.05 ? 'water' : w.data.surface(p.pos.x, p.pos.z)
    this.audio.step(s, p.sprinting ? 0.9 : p.speed > 3 ? 0.7 : 0.45)
  }

  // ------------------------------------------------------------------ rendering
  render(alpha: number, dt: number): void {
    if (this.showroomKind) { this.renderShowroom(dt); return }
    if (!this.world || !this.player) return
    const w = this.world
    const t = w.data
    const paused = this.mode !== 'playing'
    const simAlpha = paused ? 1 : alpha
    for (const v of this.vehicles) {
      v.phys.originAt(simAlpha, this.tmp.p, this.tmp.q)
      v.visual.root.position.copy(this.tmp.p)
      v.visual.root.quaternion.copy(this.tmp.q)
      v.visual.updateVisual(v.phys.wheels, v.phys.steer, Math.abs(v.phys.speed) * 3.6, v.phys.rpm, v.phys.gearLabel)
      const isActive = v === this.active
      v.visual.setLights(isActive && this.lightsOn, isActive ? v.phys.input.brake : 0, isActive && v.phys.reverse)
      v.visual.setDirt(v.phys.dirt, w.biome, t.biome.palette.mud)
    }
    const fdt = paused ? 0 : dt
    this.player.render(simAlpha, this.mode === 'title' ? dt : fdt, this.scene)
    // Camera.
    const look = this.mode === 'playing' ? this.input.takeLook() : (this.input.takeLook(), { x: 0, y: 0 })
    const zoom = this.mode === 'playing' ? this.input.takeZoom() : (this.input.takeZoom(), 0)
    const rigRoot = this.player.rig.root
    const charPos = rigRoot.getWorldPosition(this.tmp.v)
    if (this.mode === 'title' || this.mode === 'loading' || this.mode === 'boot') {
      this.titleCamera(dt)
    } else if (this.photo) {
      const eye = this.active ? this.cockpitEye(this.active, this.tmp.w) : this.player.rig.eyePosition(this.tmp.w)
      this.cam.update(dt, { mode: 'photo', target: charPos, eye, look, zoom, terrain: t, colliders: w.scatter.colliders, moving: false })
    } else if (this.active) {
      const v = this.active
      v.phys.originAt(simAlpha, this.tmp.p, this.tmp.q)
      this.cam.update(dt, { mode: 'vehicle', target: this.tmp.p, vehicleQuat: this.tmp.q, geom: v.visual.geom, vehicleVel: v.phys.vel, look, zoom, terrain: t, colliders: w.scatter.colliders, moving: false })
    } else {
      this.cam.update(dt, { mode: 'foot', target: charPos, look, zoom, terrain: t, colliders: w.scatter.colliders, moving: this.player.speed > 0.2, heading: this.player.yaw })
    }
    const cockpit = !!this.active && this.cam.isCockpit && !this.photo
    for (const v of this.vehicles) v.visual.setCockpit(cockpit && v === this.active)
    rigRoot.visible = !(this.photo && !this.active) && !cockpit
    const camera = this.cam.camera
    const focus = this.active ? this.active.phys.pos : this.player.pos
    // World systems.
    this.sky.rate = CONFIG.vehicle.dayRate
    this.sky.update(dt, camera.position, focus, this.renderer.gl, this.renderer.gl.getPixelRatio(), paused && this.mode !== 'title')
    w.view.update(this.time + performance.now() / 1000, this.sky.lightLevel)
    w.scatter.update(focus)
    w.scatter.setNight(this.sky.night)
    w.ground.update(focus)
    const beamMat = (w.beam.children[0] as THREE.Mesh).material as THREE.ShaderMaterial
    beamMat.uniforms.uTime.value = performance.now() / 1000
    const bd = Math.hypot(focus.x - w.beam.position.x, focus.z - w.beam.position.z)
    beamMat.uniforms.uFade.value = clamp((bd - 6) / 30, 0.15, 1)
    if (!paused) {
      w.wildlife.update(dt, { player: focus, inVehicle: !!this.active, vehicleSpeed: this.active ? Math.abs(this.active.phys.speed) : 0, cam: camera.position, night: this.sky.night }, {
        call: a => this.animalCall(a), gallop: a => this.positional('gallop', a.pos, 0.9, 1),
      })
      this.observeWildlife(dt)
    }
    this.updateAudio(dt, paused)
    this.renderer.render(this.scene, camera)
    if (this.shutterPending) { this.shutterPending = false; this.takePhoto() }
  }

  private cockpitEye(v: VehicleEntity, out: THREE.Vector3): THREE.Vector3 {
    const g = v.visual.geom
    return v.visual.root.localToWorld(out.set(g.seat.x - 0.02, g.seat.y + 0.78, g.seat.z - 0.12))
  }

  private titleCamera(dt: number): void {
    const w = this.world!
    this.titleT += dt * 0.05
    const base = w.data.camps[0]
    const cam = this.cam.camera
    const r = 26
    const x = base.x + Math.sin(base.yaw + 0.9 + this.titleT) * r
    const z = base.z + Math.cos(base.yaw + 0.9 + this.titleT) * r
    cam.position.set(x, w.data.height(x, z) + 6.5, z)
    const fx = Math.sin(base.yaw), fz = Math.cos(base.yaw)
    cam.lookAt(base.x + fx * 13, w.data.height(base.x, base.z) + 1.5, base.z + fz * 13)
    if (cam.fov !== 50) { cam.fov = 50; cam.updateProjectionMatrix() }
  }

  // ------------------------------------------------------------------ wildlife
  private observeWildlife(dt: number): void {
    const w = this.world!
    const cam = this.cam.camera
    const focus = this.active ? this.active.phys.pos : this.player.pos
    const proj = this.tmp.w
    let warned = false
    for (const a of w.wildlife.animals) {
      if (!a.root.visible) continue
      const d = a.pos.distanceTo(focus)
      const safe = a.def.alert * CONFIG.wildlife.shyness * (this.active ? 0.6 : 1)
      if (!this.active && a.def.temperament === 'predator' && d < safe * 0.55 && this.warnTimer <= 0 && !warned) {
        warned = true
        this.warnTimer = 6
        this.hooks.toast(`Too close to the ${a.def.name}! Back away slowly.`, 'warn')
      }
      const j = this.save.data.journal[a.def.id]
      if (j?.observed || d > safe * 1.5 || a.state === 'flee' || a.state === 'retreat') continue
      w.wildlife.center(a, proj).project(cam)
      if (Math.abs(proj.x) > 0.6 || Math.abs(proj.y) > 0.6 || proj.z > 1) continue
      const k = (this.observe.get(a.def.id) ?? 0) + dt
      this.observe.set(a.def.id, k)
      if (k > CONFIG.wildlife.observeTime) {
        this.observe.delete(a.def.id)
        this.markJournal(a.def, { observed: true })
        this.audio.play('discover')
        this.addReward(`Observed: ${a.def.name}`, REWARDS.observe.xp, REWARDS.observe.credits)
        this.showHint(`${a.def.name} (${a.def.latin}). ${a.def.fact}`, 7)
      }
    }
  }

  private markJournal(def: SpeciesDef, patch: Partial<{ observed: boolean; photos: number; best: number; thumb: string }>): boolean {
    const d = this.save.data
    const prev = d.journal[def.id] ?? { species: def.id, photos: 0, best: 0, observed: false, thumb: '', at: Date.now() }
    const isNew = !d.journal[def.id] || (!prev.observed && prev.photos === 0)
    this.save.update({ journal: { ...d.journal, [def.id]: { ...prev, ...patch, at: prev.at || Date.now() } } })
    return isNew
  }

  private animalCall(a: Animal): void {
    this.positional('call', a.pos, 1, 1, a.def.call)
  }

  private positional(kind: 'call' | 'gallop', pos: THREE.Vector3, vol: number, rate: number, call?: SpeciesDef['call']): void {
    const cam = this.cam.camera
    const d = cam.position.distanceTo(pos)
    const gain = vol * Math.pow(clamp(1 - d / (kind === 'call' ? 320 : 120), 0, 1), 2)
    const rel = this.tmp.v.copy(pos).sub(cam.position).applyQuaternion(this.tmp.q.copy(cam.quaternion).invert())
    const pan = clamp(rel.x / Math.max(4, Math.hypot(rel.x, rel.z)), -1, 1)
    if (kind === 'call' && call) this.audio.call(call, gain, pan)
    else this.audio.playNamed('gallop', gain, pan, rate)
  }

  private takePhoto(): void {
    const w = this.world!
    const cam = this.cam.camera
    this.audio.shutter()
    // Thumbnail of exactly what was rendered this frame.
    const g = this.snapCanvas.getContext('2d')!
    const src = this.renderer.gl.domElement
    const sa = src.width / src.height, da = this.snapCanvas.width / this.snapCanvas.height
    const sw = sa > da ? src.height * da : src.width, sh = sa > da ? src.height : src.width / da
    g.drawImage(src, (src.width - sw) / 2, (src.height - sh) / 2, sw, sh, 0, 0, this.snapCanvas.width, this.snapCanvas.height)
    const thumb = this.snapCanvas.toDataURL('image/jpeg', 0.72)
    let best: { a: Animal; score: number } | null = null
    const c = this.tmp.v, top = this.tmp.w
    for (const a of w.wildlife.animals) {
      if (!a.root.visible) continue
      const dist = a.pos.distanceTo(cam.position)
      if (dist > 260) continue
      w.wildlife.center(a, c)
      top.copy(c)
      top.y += a.height * 0.5
      // Occlusion by terrain.
      let hidden = false
      for (let i = 1; i < 10; i++) {
        const k = i / 10
        const x = lerp(cam.position.x, c.x, k), z = lerp(cam.position.z, c.z, k), y = lerp(cam.position.y, c.y, k)
        if (w.data.height(x, z) > y + 0.3) { hidden = true; break }
      }
      if (hidden) continue
      c.project(cam)
      top.project(cam)
      if (c.z > 1 || Math.abs(c.x) > 1 || Math.abs(c.y) > 1) continue
      const size = Math.max(Math.abs(top.y - c.y) * 2, (a.length / Math.max(1, a.height)) * Math.abs(top.y - c.y) * 1.2) / 2
      const s = photoScore(c.x, c.y, size)
      if (!best || s > best.score) best = { a, score: s }
    }
    if (!best) { this.hooks.photo({ species: null, score: 0, isNew: false, thumb, xp: 0, credits: 0 }); return }
    const def = best.a.def
    const prev = this.save.data.journal[def.id]
    const firstPhoto = !prev || prev.photos === 0
    const better = !prev || best.score > prev.best
    const isNew = this.markJournal(def, { photos: (prev?.photos ?? 0) + 1, best: Math.max(prev?.best ?? 0, best.score), ...(better ? { thumb } : {}) })
    const now = this.time
    const cool = (this.photoCooldown.get(def.id) ?? -99) + 12 > now
    this.photoCooldown.set(def.id, now)
    let xp = 0, credits = 0
    if (firstPhoto) { xp = REWARDS.newSpecies.xp; credits = REWARDS.newSpecies.credits; this.audio.play('discover') }
    else if (!cool) { xp = Math.round(REWARDS.photo.xp * (0.5 + best.score)); credits = Math.round(REWARDS.photo.credits * (0.5 + best.score)) }
    this.hooks.photo({ species: def, score: best.score, isNew: isNew || firstPhoto, thumb, xp, credits })
    if (xp > 0) this.addReward(firstPhoto ? `New species: ${def.name}` : `Photo: ${def.name} (${Math.round(best.score * 100)}%)`, xp, credits)
  }

  // ------------------------------------------------------------------ audio
  private updateAudio(dt: number, paused: boolean): void {
    if (paused || this.mode !== 'playing') {
      this.audio.setEngine(false, 850, 0)
      if (this.mode !== 'playing') this.audio.stopLoops()
      return
    }
    const w = this.world!
    const t = w.data
    const v = this.active
    this.audio.setEngine(!!v || this.player.mode === 'exit', v?.phys.rpm ?? 850, v?.phys.input.throttle ?? 0)
    this.ambTimer -= dt
    if (this.ambTimer <= 0) {
      this.ambTimer = 0.5
      // Distance to the nearest river or waterfall for the water bed.
      const p = this.cam.camera.position
      let dm = 1e9
      for (const r of t.rivers) for (let i = 0; i < r.length; i += 2) dm = Math.min(dm, Math.hypot(r[i].x - p.x, r[i].z - p.z))
      if (t.waterfall) dm = Math.min(dm, Math.hypot(t.waterfall.x - p.x, t.waterfall.z - p.z) * 0.5)
      this.riverLevel = clamp(1 - dm / 90, 0, 1)
    }
    const b = w.biome
    const day = 1 - this.sky.night
    const insects = b === 'rainforest' ? 1 : b === 'safari' ? 0.45 + this.sky.night * 0.5 : b === 'desert' ? 0.15 * this.sky.night : 0.08
    const birds = (b === 'rainforest' ? 1.4 : b === 'safari' ? 1 : b === 'himalaya' ? 0.5 : 0.15) * day
    const alt = b === 'himalaya' ? clamp((this.player.pos.y - 20) / 120, 0, 1) : 0
    this.audio.setAmbience({ insects, river: this.riverLevel, rain: this.sky.rain, wind: clamp(this.sky.wind * 0.6 + alt * 0.6 + (b === 'desert' ? 0.2 : 0), 0, 1.4), birds })
    this.audio.tick(dt)
    if (v && v.phys.waterDepth > 0.25 && Math.abs(v.phys.speed) > 2 && Math.random() < dt * 3) this.audio.playNamed('splash', 0.35, 0, 0.9 + Math.random() * 0.2)
  }

  // ------------------------------------------------------------------ HUD data
  hud(): HudState {
    const d = this.save.data
    const w = this.world!
    const p = this.player
    const v = this.active
    const prog = levelProgress(d.xp)
    const next = d.progress[w.biome].next
    const cp = w.data.checkpoints[next]
    const pos = v ? v.phys.pos : p.pos
    const dist = Math.hypot(cp.x - pos.x, cp.z - pos.z)
    let prompt = '', promptKey = ''
    if (p.mode === 'foot' && !this.photo) {
      const near = p.nearestVehicle(this.vehicles)
      const camp = this.nearestCamp(16)
      if (near) { prompt = near.v.locked ? near.v.lockText : `Enter ${near.v.def.name}`; promptKey = near.v.locked ? '' : 'F' }
      else if (camp) { prompt = `${camp.name}: rest, garage, wardrobe, travel`; promptKey = 'E' }
    } else if (v && Math.abs(v.phys.speed) < 2.2 && !this.photo) { prompt = 'Exit vehicle'; promptKey = 'F' }
    if (v && v.phys.upsideTime > 1) { prompt = 'Vehicle overturned: recover'; promptKey = 'R' }
    const h = this.sky.hour
    const hh = Math.floor(h), mm = Math.floor((h - hh) * 60)
    const b = biomeById(w.biome)
    const tempK = (Math.sin(((h - 9) / 24) * Math.PI * 2) * 0.5 + 0.5)
    const fwd = this.cam.camera.getWorldDirection(this.tmp.v)
    let hint = this.hintTimer > 0 ? this.hintText : ''
    if (!hint && p.hint) hint = p.hint
    if (!hint && v?.phys.flooded) hint = 'Engine flooding! Water is too deep for this vehicle. Fit a snorkel in the Garage.'
    return {
      mode: p.mode === 'drive' ? 'vehicle' : p.mode === 'foot' ? 'foot' : 'transition',
      speed: v ? Math.abs(v.phys.speed) * 3.6 : p.speed * 3.6, gear: v?.phys.gearLabel ?? '', rpm: v?.phys.rpm ?? 0, low: !!v?.phys.lowRange,
      lights: this.lightsOn, flooded: !!v?.phys.flooded, wading: p.wading,
      objective: next === 0 && d.progress[w.biome].done ? `Replay the ${b.name} route` : `Checkpoint ${next + 1} of ${CHECKPOINTS_PER_BIOME}`,
      distance: dist, checkpoint: next, total: CHECKPOINTS_PER_BIOME,
      level: prog.level, xpInto: prog.into, xpSpan: prog.span, credits: d.credits,
      prompt, promptKey, heading: Math.atan2(fwd.x, fwd.z), weather: this.sky.weatherName,
      temp: Math.round(lerp(b.temp[0], b.temp[1], tempK) - (b.id === 'himalaya' ? Math.max(0, (p.pos.y - 40) / 25) : 0)),
      clock: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`, biome: b.name,
      photo: this.photo, photoFov: this.cam.photoFov, hint, vehicleName: v?.def.name ?? '',
      cam: v ? VEHICLE_CAM_NAMES[this.cam.vehicleCam] : this.cam.footPresetName,
    }
  }

  /** Data for the minimap and world map (positions in 0..1 map space, +x right, +z down). */
  mapInfo(): { canvas: HTMLCanvasElement; player: { x: number; z: number; yaw: number }; next: { x: number; z: number } | null; checkpoints: { x: number; z: number; done: boolean }[]; camps: { id: string; name: string; x: number; z: number; found: boolean }[]; vehicles: { x: number; z: number; name: string }[] } {
    const w = this.world!
    const m = (x: number) => (x + HALF) / WORLD
    const d = this.save.data
    const next = d.progress[w.biome].next
    const pos = this.active ? this.active.phys.pos : this.player.pos
    const fwd = this.active ? this.active.phys.forward : new THREE.Vector3(Math.sin(this.player.yaw), 0, Math.cos(this.player.yaw))
    const found = d.progress[w.biome].camps
    return {
      canvas: w.view.mapCanvas,
      player: { x: m(pos.x), z: m(pos.z), yaw: Math.atan2(fwd.x, fwd.z) },
      next: w.data.checkpoints[next] ? { x: m(w.data.checkpoints[next].x), z: m(w.data.checkpoints[next].z) } : null,
      checkpoints: w.data.checkpoints.map((c, i) => ({ x: m(c.x), z: m(c.z), done: i < next })),
      camps: w.data.camps.map(c => ({ id: c.id, name: c.name, x: m(c.x), z: m(c.z), found: found.includes(c.id) })),
      vehicles: this.vehicles.filter(v => !v.locked && v !== this.active).map(v => ({ x: m(v.phys.pos.x), z: m(v.phys.pos.z), name: v.def.name })),
    }
  }

  get cameraYaw(): number { return this.cam.yaw }

  // ------------------------------------------------------------------ camp services
  rest(): void {
    const h = this.sky.hour
    const target = h >= 5 && h < 16 ? 18 : 7
    this.sky.hour = target
    this.save.update({ hour: target })
    if (Math.random() < 0.5) this.sky.cycleWeather()
    this.hooks.toast(target === 7 ? 'You rest until dawn.' : 'You rest until dusk.')
  }

  async fastTravel(campId: string, biome?: BiomeId): Promise<void> {
    if (this.player.mode !== 'foot') {
      const v = this.player.vehicle
      this.player.place(this.world!.data, this.player.pos.x, this.player.pos.z, this.player.yaw)
      v?.visual.setDoor(0)
    }
    if (biome && biome !== this.world!.biome) {
      await this.loadBiome(biome, campId)
      const b = biomeById(biome)
      this.hooks.banner(b.name, b.subtitle)
    } else {
      this.placeAtCamp(campId, false)
      this.mode = 'playing'
    }
  }

  canTravel(biome: BiomeId): boolean { return this.level >= biomeById(biome).unlockLevel }

  // ------------------------------------------------------------------ garage
  openShowroom(kind: 'garage' | 'wardrobe'): void {
    this.showroomKind = kind
    if (this.mode === 'playing') this.mode = 'menu'
    this.audio.setEngine(false, 850, 0)
    if (kind === 'garage') this.showGarageVehicle(this.active?.def.id ?? this.save.data.vehicle)
    else {
      if (!this.wardrobeRig) {
        this.wardrobeRig = new CharacterRig(this.charSrc)
        this.wardrobeRig.root.traverse(o => { if ((o as THREE.Mesh).isMesh) o.castShadow = true })
      }
      this.wardrobeRig.setOutfit(this.save.data.outfit)
      this.wardrobeRig.root.rotation.y = 0
      this.showroom.setSubject(this.wardrobeRig.root, 0.9, 1.05)
      this.showroom.yaw = 0.35
    }
  }

  closeShowroom(): void {
    if (!this.showroomKind) return
    this.showroomKind = null
    this.showroom.setSubject(null)
  }

  showGarageVehicle(id: VehicleId): void {
    this.garageVehicle = id
    let vis = this.garagePreview.get(id)
    if (!vis) {
      vis = new VehicleVisual(vehicleById(id), this.vehicleGltf.get(id)!.scene, false)
      this.garagePreview.set(id, vis)
    }
    vis.applyConfig(this.save.data.configs[id])
    vis.setDirt(0, 'safari', '#000')
    vis.setLights(false, 0, false)
    const g = vis.geom
    vis.root.position.set(0, -g.minY + 0.08 - g.wheelY + g.wheelY, 0)
    vis.root.position.y = g.wheelR - g.wheelY + 0.08
    vis.updateVisual([0, 1, 2, 3].map(() => ({ steer: 0, spin: 0, comp: 0 })), 0, 0, 850, '1')
    this.showroom.setSubject(vis.root, g.L * 0.55, (g.maxY + g.minY) * 0.5 + g.wheelR - g.wheelY + 0.08)
  }

  private renderShowroom(dt: number): void {
    const c = this.renderer.gl.domElement
    const aspect = c.clientWidth / Math.max(1, c.clientHeight)
    if (this.showroomKind === 'wardrobe' && this.wardrobeRig) {
      this.wardrobeRig.update(dt, { speed: 0, sprint: false, grounded: true, air: 0, turning: 0, seated: false, photo: false, reach: false, interact: false, driving: false, landed: false })
    }
    this.showroom.update(dt, aspect)
    this.renderer.render(this.showroom.scene, this.showroom.camera)
  }

  private applyVehicleConfig(id: VehicleId): void {
    const cfg = this.save.data.configs[id]
    const e = this.vehicles.find(v => v.def.id === id)!
    e.visual.applyConfig(cfg)
    e.phys.config = cfg
    this.garagePreview.get(id)?.applyConfig(cfg)
  }

  private spend(cost: number): boolean {
    const d = this.save.data
    if (d.credits < cost) { this.audio.play('error'); this.hooks.toast(`Not enough credits (${cost.toLocaleString()} cr needed)`, 'warn'); return false }
    this.save.update({ credits: d.credits - cost })
    return true
  }

  buyVehicle(id: VehicleId): void {
    const def = vehicleById(id)
    const d = this.save.data
    if (d.owned.includes(id)) return
    if (this.level < def.unlockLevel) { this.audio.play('error'); this.hooks.toast(`Reach level ${def.unlockLevel} to unlock the ${def.name}`, 'warn'); return }
    if (!this.spend(def.price)) return
    this.save.update({ owned: [...this.save.data.owned, id] })
    this.refreshLocks()
    this.audio.play('unlock')
    this.hooks.toast(`${def.name} purchased! It is parked at Base Camp.`, 'reward')
  }

  /** Make `id` the expedition vehicle and deliver it next to the explorer. */
  deliverVehicle(id: VehicleId): void {
    if (!this.save.data.owned.includes(id) || !this.world) return
    this.save.update({ vehicle: id })
    const e = this.vehicles.find(v => v.def.id === id)!
    if (e === this.player.vehicle) return
    const p = this.player.pos
    const yaw = this.player.yaw
    const sx = Math.cos(yaw), sz = -Math.sin(yaw)
    e.phys.place(this.world.data, p.x + sx * 5 + Math.sin(yaw) * 3, p.z + sz * 5 + Math.cos(yaw) * 3, yaw)
    e.phys.input.handbrake = true
    this.hooks.toast(`${e.def.name} delivered next to you`, 'reward')
  }

  setPaint(id: VehicleId, paint: string): void { this.patchConfig(id, { paint }) }
  setFinish(id: VehicleId, finish: Finish): void { this.patchConfig(id, { finish }) }
  setRim(id: VehicleId, rim: string): void { this.patchConfig(id, { rim }) }
  /** Free: restore factory paint, finish and wheels (upgrades and accessories are kept). */
  resetLook(id: VehicleId): void {
    const d = defaultVehicleConfig(id)
    this.patchConfig(id, { paint: d.paint, finish: d.finish, rim: d.rim })
  }

  buyUpgrade(id: VehicleId, up: UpgradeId): void {
    const cfg = this.save.data.configs[id]
    const lvl = cfg.upgrades[up]
    const def = UPGRADES.find(u => u.id === up)!
    if (lvl >= def.levels.length - 1) return
    if (!this.spend(def.prices[lvl + 1])) return
    this.audio.play('unlock')
    this.patchConfig(id, { upgrades: { ...cfg.upgrades, [up]: lvl + 1 } })
  }

  toggleAccessory(id: VehicleId, acc: AccessoryId): void {
    const cfg = this.save.data.configs[id]
    const owned = this.save.data.configs[id].accessories.includes(acc)
    if (!owned) {
      const def = ACCESSORIES.find(a => a.id === acc)!
      if (!this.spend(def.price)) return
      this.audio.play('unlock')
      this.patchConfig(id, { accessories: [...cfg.accessories, acc] })
    } else this.patchConfig(id, { accessories: cfg.accessories.filter(a => a !== acc) })
  }

  private patchConfig(id: VehicleId, patch: Partial<typeof this.save.data.configs[VehicleId]>): void {
    const d = this.save.data
    this.save.update({ configs: { ...d.configs, [id]: { ...d.configs[id], ...patch } } })
    this.applyVehicleConfig(id)
  }

  // ------------------------------------------------------------------ wardrobe
  setOutfitItem(slot: SlotId, itemId: string): boolean {
    const it = WARDROBE[slot].items.find(i => i.id === itemId)
    if (!it) return false
    if (!isUnlocked(it.unlock, this.unlockCtx)) { this.audio.play('error'); this.hooks.toast(`Locked: ${unlockText(it.unlock)}`, 'warn'); return false }
    this.applyOutfit({ ...this.save.data.outfit, [slot]: itemId })
    return true
  }

  applyPreset(id: string): boolean {
    const p = OUTFIT_PRESETS.find(x => x.id === id)
    if (!p) return false
    if (!isUnlocked(p.unlock, this.unlockCtx)) { this.audio.play('error'); this.hooks.toast(`Locked: ${unlockText(p.unlock)}`, 'warn'); return false }
    this.applyOutfit({ ...this.save.data.outfit, ...p.outfit })
    return true
  }

  private applyOutfit(o: Outfit): void {
    this.save.update({ outfit: o })
    this.player.rig.setOutfit(o)
    this.wardrobeRig?.setOutfit(o)
    this.audio.play('ui')
  }

  /** Debug/test helper. */
  teleport(x: number, z: number): void {
    if (this.player.mode === 'foot') this.player.place(this.world!.data, x, z, this.player.yaw)
  }
}

export { angleDiff, damp }
