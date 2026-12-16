import * as THREE from 'three'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { CONFIG } from './config'
import { SPECIES, type BiomeDef, type ModelId, type SpeciesDef } from './data'
import { angleDiff, clamp, damp, mulberry32 } from './noise'
import type { ColliderHash } from './scatter'
import type { TerrainData } from './terrain'

const FACING: Record<ModelId, number> = { bear: -Math.PI / 2, camel: -Math.PI / 2, deer: -Math.PI / 2, elephant: -Math.PI / 2, tiger: -Math.PI / 2, zebra: 0, giraffe: Math.PI }
export type AnimalState = 'graze' | 'walk' | 'alert' | 'flee' | 'drink' | 'retreat'
type Herd = { x: number; z: number; tx: number; tz: number; timer: number; alarm: number; species: SpeciesDef }

export type Animal = {
  def: SpeciesDef
  herd: Herd
  root: THREE.Group
  model: THREE.Object3D
  mixer: THREE.AnimationMixer
  action: THREE.AnimationAction
  neck?: THREE.Bone
  pos: THREE.Vector3
  yaw: number
  speed: number
  state: AnimalState
  timer: number
  tx: number; tz: number
  offset: { x: number; z: number }
  graze: number
  height: number
  length: number
  callTimer: number
  alerted: boolean
  lod: number
  acc: number
  pitch: number
  pend: number
  id: number
  neckRest?: THREE.Quaternion
}

export type WildlifeContext = { player: THREE.Vector3; inVehicle: boolean; vehicleSpeed: number; cam: THREE.Vector3; night: number }
export type WildlifeEvents = { call?: (a: Animal) => void; gallop?: (a: Animal) => void }

type ModelInfo = { scene: THREE.Object3D; clip: THREE.AnimationClip; minY: number; size: THREE.Vector3 }

/** Herds of skinned, animated animals with grazing, drinking, alert and flight behaviour. */
export class Wildlife {
  readonly group = new THREE.Group()
  readonly animals: Animal[] = []
  private herds: Herd[] = []
  private materials = new Map<string, THREE.Material>()
  private frame = 0
  private tmpQ = new THREE.Quaternion()
  private tmpV = new THREE.Vector3()

  constructor(private data: TerrainData, biome: BiomeDef, models: Partial<Record<ModelId, GLTF>>, private colliders: ColliderHash, quality: 'low' | 'medium' | 'high') {
    const info = new Map<ModelId, ModelInfo>()
    for (const [id, g] of Object.entries(models) as [ModelId, GLTF][]) {
      g.scene.updateMatrixWorld(true)
      const box = new THREE.Box3().setFromObject(g.scene)
      info.set(id, { scene: g.scene, clip: g.animations[0], minY: box.min.y, size: box.getSize(new THREE.Vector3()) })
    }
    const rand = mulberry32(biome.seed * 7 + 11)
    const qScale = quality === 'low' ? 0.5 : quality === 'medium' ? 0.75 : 1
    const base = data.camps[0]
    for (const sid of biome.species) {
      const def = SPECIES.find(s => s.id === sid)
      if (!def || !info.has(def.model)) continue
      const groups = Math.max(1, Math.round(def.groups * qScale))
      for (let g = 0; g < groups; g++) {
        const spot = this.findSpot(rand, def, base, g)
        if (!spot) continue
        const herd: Herd = { x: spot.x, z: spot.z, tx: spot.x, tz: spot.z, timer: rand() * 20, alarm: 0, species: def }
        this.herds.push(herd)
        const n = def.herd[0] + Math.floor(rand() * (def.herd[1] - def.herd[0] + 1))
        for (let i = 0; i < n; i++) {
          const a = this.spawn(def, info.get(def.model)!, herd, rand)
          this.animals.push(a)
          this.group.add(a.root)
        }
      }
    }
  }

  private findSpot(rand: () => number, def: SpeciesDef, base: { x: number; z: number }, g: number): { x: number; z: number } | null {
    const t = this.data
    // Some safari/desert groups gather at water.
    if (t.pools.length && g % 2 === 0 && def.temperament !== 'predator') {
      const p = t.pools[Math.floor(rand() * t.pools.length)]
      const ang = rand() * Math.PI * 2
      const x = p.x + Math.cos(ang) * (p.r + 14), z = p.z + Math.sin(ang) * (p.r + 14)
      if (this.okSpot(x, z, base)) return { x, z }
    }
    for (let tries = 0; tries < 60; tries++) {
      const x = (rand() - 0.5) * 1400, z = (rand() - 0.5) * 1400
      if (def.temperament === 'predator' && Math.hypot(x - base.x, z - base.z) < 220) continue
      if (this.okSpot(x, z, base)) return { x, z }
    }
    return null
  }

  private okSpot(x: number, z: number, base: { x: number; z: number }): boolean {
    const t = this.data
    if (!t.inBounds(x, z, 60) || Math.hypot(x - base.x, z - base.z) < 70) return false
    if (t.waterDepth(x, z) > 0.05) return false
    const n = t.normal(x, z, { x: 0, y: 1, z: 0 })
    return n.y > 0.85 && t.height(x, z) < t.snowLine + 30
  }

  private materialFor(def: SpeciesDef, src: THREE.Material): THREE.Material {
    const key = def.id
    let m = this.materials.get(key)
    if (m) return m
    const mat = (src as THREE.MeshStandardMaterial).clone()
    mat.roughness = 0.92
    mat.metalness = 0
    if (def.tint) {
      const tint = { value: new THREE.Color(def.tint) }
      const amount = { value: def.tintAmount ?? 0.5 }
      mat.onBeforeCompile = sh => {
        sh.uniforms.uTint = tint
        sh.uniforms.uTintAmt = amount
        sh.fragmentShader = sh.fragmentShader
          .replace('#include <common>', '#include <common>\nuniform vec3 uTint;\nuniform float uTintAmt;')
          .replace('#include <map_fragment>', `#include <map_fragment>
  { float l = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
    diffuseColor.rgb = mix(diffuseColor.rgb, uTint * (0.35 + l * 1.6), uTintAmt); }`)
      }
      mat.customProgramCacheKey = () => `tint-${key}`
    }
    this.materials.set(key, mat)
    m = mat
    return m
  }

  private spawn(def: SpeciesDef, info: ModelInfo, herd: Herd, rand: () => number): Animal {
    const model = cloneSkinned(info.scene)
    const s = def.scale * (0.88 + rand() * 0.24)
    model.scale.setScalar(s)
    model.rotation.y = FACING[def.model]
    model.position.y = -info.minY * s
    let neck: THREE.Bone | undefined
    model.traverse(o => {
      const mesh = o as THREE.SkinnedMesh
      if (mesh.isMesh) {
        mesh.material = this.materialFor(def, mesh.material as THREE.Material)
        mesh.castShadow = true
        mesh.receiveShadow = false
        mesh.frustumCulled = true
      }
      if ((o as THREE.Bone).isBone && o.name.endsWith('Head_0')) neck = o as THREE.Bone
    })
    const root = new THREE.Group()
    root.add(model)
    root.rotation.order = 'YXZ'
    const mixer = new THREE.AnimationMixer(model)
    const action = mixer.clipAction(info.clip)
    action.play()
    action.time = rand() * info.clip.duration
    const ox = (rand() - 0.5) * 18, oz = (rand() - 0.5) * 18
    const x = herd.x + ox, z = herd.z + oz
    const pos = new THREE.Vector3(x, this.data.height(x, z), z)
    const yaw = rand() * Math.PI * 2
    root.position.copy(pos)
    root.rotation.y = yaw
    const horiz = Math.max(info.size.x, info.size.z) * s
    return {
      def, herd, root, model, mixer, action, neck, pos, yaw, speed: 0, state: 'graze', timer: 3 + rand() * 8,
      tx: x, tz: z, offset: { x: ox, z: oz }, graze: 1, height: info.size.y * s, length: horiz,
      callTimer: 15 + rand() * 60, alerted: false, lod: 0, acc: 0, pitch: 0, pend: 0, id: this.animals.length,
      neckRest: neck && !info.clip.tracks.some(tr => tr.name.startsWith(neck!.name + '.quaternion')) ? neck.quaternion.clone() : undefined,
    }
  }

  /** World-space body centre for photo framing. */
  center(a: Animal, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(a.pos).setY(a.pos.y + a.height * 0.55)
  }

  update(dt: number, ctx: WildlifeContext, ev: WildlifeEvents): void {
    this.frame++
    const shy = CONFIG.wildlife.shyness
    for (const h of this.herds) {
      h.alarm = Math.max(0, h.alarm - dt)
      h.timer -= dt
      if (h.timer <= 0 && h.alarm <= 0) {
        h.timer = 25 + Math.random() * 40
        // Wander, sometimes towards water.
        const pool = this.data.pools.length && Math.random() < 0.35 ? this.data.pools[Math.floor(Math.random() * this.data.pools.length)] : null
        for (let i = 0; i < 8; i++) {
          const ang = Math.random() * Math.PI * 2
          const r = pool ? pool.r + 6 : 30 + Math.random() * 60
          const cx = pool ? pool.x : h.x, cz = pool ? pool.z : h.z
          const x = cx + Math.cos(ang) * r, z = cz + Math.sin(ang) * r
          if (this.data.inBounds(x, z, 50) && this.data.waterDepth(x, z) < 0.3) { h.tx = x; h.tz = z; break }
        }
      }
    }
    for (const a of this.animals) {
      const dx = a.pos.x - ctx.player.x, dz = a.pos.z - ctx.player.z
      const d = Math.hypot(dx, dz)
      const camD = a.pos.distanceTo(ctx.cam)
      a.lod = camD > 330 ? 2 : camD > 130 ? 1 : 0
      a.acc += dt
      // Far animals think less often and are hidden.
      if (a.lod === 2 && a.acc < 0.5) { a.root.visible = false; continue }
      const sdt = a.acc
      a.acc = 0
      this.think(a, sdt, d, dx, dz, ctx, shy, ev)
      this.move(a, sdt)
      a.root.visible = a.lod < 2
      if (a.lod === 2) continue
      a.pend += sdt
      if (a.lod === 1 && (this.frame + a.id) % 3 !== 0) continue
      this.animate(a, a.pend)
      a.pend = 0
    }
  }

  private think(a: Animal, dt: number, d: number, dx: number, dz: number, ctx: WildlifeContext, shy: number, ev: WildlifeEvents): void {
    const def = a.def
    let A = def.alert * shy * (ctx.inVehicle ? 0.6 : 1) * (1 - ctx.night * 0.2)
    if (ctx.inVehicle && ctx.vehicleSpeed > 9) A *= 1.35
    const fleeD = def.temperament === 'giant' ? A * 0.4 : A * 0.6
    const away = Math.atan2(dx, dz)
    a.timer -= dt
    a.callTimer -= dt
    if (a.callTimer <= 0) {
      a.callTimer = 30 + Math.random() * 70
      if (d < 260) ev.call?.(a)
    }
    if (a.herd.alarm > 0 && a.state !== 'flee' && d < A * 1.6) { a.state = def.temperament === 'predator' ? 'retreat' : 'flee'; a.timer = 6 }
    if (d < fleeD || (ctx.inVehicle && ctx.vehicleSpeed > 9 && d < A * 0.8)) {
      if (a.state !== 'flee' && a.state !== 'retreat') {
        a.state = def.temperament === 'predator' && d > fleeD * 0.6 ? 'retreat' : 'flee'
        a.timer = 8 + Math.random() * 4
        if (def.temperament !== 'predator') a.herd.alarm = 8
        if (Math.random() < 0.6) ev.call?.(a)
      }
    } else if (d < A && a.state !== 'flee' && a.state !== 'retreat') {
      if (a.state !== 'alert') {
        a.state = 'alert'
        a.timer = 3 + Math.random() * 3
        if (!a.alerted && Math.random() < 0.4) ev.call?.(a)
        a.alerted = true
      }
    }
    switch (a.state) {
      case 'flee': case 'retreat': {
        a.tx = a.pos.x + Math.sin(away) * 40
        a.tz = a.pos.z + Math.cos(away) * 40
        if (a.timer <= 0 && d > A * 1.2) { a.state = 'walk'; a.timer = 6; a.herd.x = a.pos.x; a.herd.z = a.pos.z; a.herd.tx = a.pos.x; a.herd.tz = a.pos.z }
        if (a.state === 'flee' && d < 70 && Math.random() < dt * 0.8) ev.gallop?.(a)
        break
      }
      case 'alert':
        // Stand still, watch the player; settle down if they keep their distance.
        if (a.timer <= 0) { a.state = d < A ? 'alert' : 'graze'; a.timer = 3 + Math.random() * 3; if (d >= A) a.alerted = false }
        if (def.temperament === 'predator' && d < A * 0.8) { a.state = 'retreat'; a.timer = 6 }
        break
      default: {
        if (a.timer <= 0) {
          const hx = a.herd.tx + a.offset.x, hz = a.herd.tz + a.offset.z
          const far = Math.hypot(hx - a.pos.x, hz - a.pos.z) > 6
          if (far || Math.random() < 0.4) {
            a.state = 'walk'
            a.tx = far ? hx : a.pos.x + (Math.random() - 0.5) * 14
            a.tz = far ? hz : a.pos.z + (Math.random() - 0.5) * 14
            a.timer = 6 + Math.random() * 10
          } else {
            const nearWater = this.data.waterDepth(a.pos.x + Math.sin(a.yaw) * 3, a.pos.z + Math.cos(a.yaw) * 3) > 0.05
            a.state = nearWater ? 'drink' : 'graze'
            a.timer = 5 + Math.random() * 10
          }
        }
        if (a.state === 'walk' && Math.hypot(a.tx - a.pos.x, a.tz - a.pos.z) < 1.5) { a.state = 'graze'; a.timer = 4 + Math.random() * 8 }
        a.herd.x = damp(a.herd.x, a.herd.tx, 0.05, dt)
        a.herd.z = damp(a.herd.z, a.herd.tz, 0.05, dt)
      }
    }
  }

  private move(a: Animal, dt: number): void {
    const def = a.def
    const t = this.data
    const want = a.state === 'flee' ? def.run : a.state === 'retreat' ? def.walk * 2.2 : a.state === 'walk' ? def.walk : 0
    a.speed = damp(a.speed, want, a.state === 'flee' ? 2.5 : 1.8, dt)
    if (a.speed > 0.05 || a.state === 'alert') {
      const desired = a.state === 'alert' ? a.yaw : Math.atan2(a.tx - a.pos.x, a.tz - a.pos.z)
      a.yaw += clamp(angleDiff(a.yaw, desired), -2.4 * dt, 2.4 * dt)
      const nx = a.pos.x + Math.sin(a.yaw) * a.speed * dt
      const nz = a.pos.z + Math.cos(a.yaw) * a.speed * dt
      const deep = t.waterDepth(nx, nz) > (def.temperament === 'giant' ? 1.0 : 0.45)
      const steep = (t.height(nx, nz) - t.height(a.pos.x, a.pos.z)) / Math.max(1e-3, a.speed * dt) > 0.9
      if (!deep && !steep && t.inBounds(nx, nz, 30)) { a.pos.x = nx; a.pos.z = nz }
      else { a.yaw += 1.2 * dt * (a.length > 3 ? 1 : 2); a.tx = a.pos.x + Math.sin(a.yaw + 1) * 20; a.tz = a.pos.z + Math.cos(a.yaw + 1) * 20 }
      const out = { x: 0, z: 0 }
      if (this.colliders.resolve(a.pos.x, a.pos.z, a.length * 0.3, out)) { a.pos.x = out.x; a.pos.z = out.z }
    }
    a.pos.y = t.height(a.pos.x, a.pos.z)
    const half = a.length * 0.4
    const hf = t.height(a.pos.x + Math.sin(a.yaw) * half, a.pos.z + Math.cos(a.yaw) * half)
    const hb = t.height(a.pos.x - Math.sin(a.yaw) * half, a.pos.z - Math.cos(a.yaw) * half)
    a.pitch = damp(a.pitch, -Math.atan2(hf - hb, half * 2), 6, dt)
    a.root.position.copy(a.pos)
    a.root.position.y = Math.min(hf, hb, a.pos.y) + 0.02
    a.root.rotation.set(a.pitch, a.yaw, 0)
  }

  private animate(a: Animal, dt: number): void {
    const def = a.def
    const moving = a.speed > 0.08
    // Walk clip ~ the species walk speed; faster gaits speed the cycle up (cap 2.6x).
    const ts = moving ? clamp(a.speed / def.walk, 0.4, 2.6) : 0
    a.action.timeScale = damp(a.action.timeScale, ts, 6, dt)
    a.mixer.update(dt)
    const grazing = a.state === 'graze' || a.state === 'drink'
    a.graze = damp(a.graze, grazing && !moving ? 1 : a.state === 'alert' ? -0.35 : 0, 2.2, dt)
    if (a.neck && a.neckRest) a.neck.quaternion.copy(a.neckRest)
    if (a.neck && Math.abs(a.graze) > 0.01) {
      const parent = a.neck.parent!
      parent.updateWorldMatrix(true, false)
      const fwd = this.tmpV.set(Math.sin(a.yaw), 0, Math.cos(a.yaw))
      const axis = fwd.cross(new THREE.Vector3(0, 1, 0)).normalize()
      const pq = parent.getWorldQuaternion(this.tmpQ).invert()
      axis.applyQuaternion(pq).normalize()
      const amount = def.model === 'giraffe' ? 0.6 : def.model === 'elephant' ? 0.35 : 0.85
      a.neck.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, -a.graze * amount))
    }
  }

  dispose(): void {
    for (const a of this.animals) a.mixer.stopAllAction()
    for (const m of this.materials.values()) m.dispose()
    this.group.removeFromParent()
  }
}
