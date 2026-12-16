import * as THREE from 'three'
import { CHAR_SCALE, type CharacterRig } from './character'
import { angleDiff, clamp, damp, lerp, smoothstep } from './noise'
import type { ColliderHash } from './scatter'
import type { TerrainData } from './terrain'
import type { VehicleVisual, VehiclePhysics } from './vehicle'
import type { VehicleDef } from './data'
import { CONFIG } from './config'

export type VehicleEntity = { def: VehicleDef; visual: VehicleVisual; phys: VehiclePhysics; locked: boolean; lockText: string }
export type PlayerMode = 'foot' | 'enter' | 'drive' | 'exit'
type Phase = 'approach' | 'open' | 'climb' | 'close' | 'none'

const SIT_HIP = 0.315 * CHAR_SCALE

export type FootInput = { x: number; y: number; sprint: boolean; walk: boolean; jump: boolean; camYaw: number }

/**
 * On-foot controller (terrain-following capsule with circle collisions) and the scripted
 * walk-to-door / open / climb-in / close sequence that hands control to the vehicle.
 */
export class Player {
  readonly pos = new THREE.Vector3()
  readonly prevPos = new THREE.Vector3()
  readonly vel = new THREE.Vector3()
  yaw = 0
  prevYaw = 0
  grounded = true
  airTime = 0
  mode: PlayerMode = 'foot'
  vehicle: VehicleEntity | null = null
  phase: Phase = 'none'
  private phaseT = 0
  private local = { from: new THREE.Vector3(), to: new THREE.Vector3(), yawFrom: 0, yawTo: 0 }
  photo = false
  interactT = 0
  landed = false
  private landT = 0
  turning = 0
  speed = 0
  sprinting = false
  wading = 0
  stepDist = 0
  onStep?: (groundY: number) => void
  onLand?: (impact: number) => void
  onJump?: () => void
  onDoor?: (open: boolean) => void
  hint = ''
  private footprints: { x: number; z: number; r: number }[] = []
  private tmp = new THREE.Vector3()

  constructor(readonly rig: CharacterRig) {}

  place(t: TerrainData, x: number, z: number, yaw: number): void {
    this.pos.set(x, t.height(x, z), z)
    this.prevPos.copy(this.pos)
    this.vel.set(0, 0, 0)
    this.yaw = this.prevYaw = yaw
    this.mode = 'foot'
    this.vehicle = null
    this.phase = 'none'
    this.grounded = true
    this.rig.root.removeFromParent()
  }

  stepFoot(dt: number, inp: FootInput, t: TerrainData, col: ColliderHash, vehicles: VehicleEntity[]): void {
    this.prevPos.copy(this.pos)
    this.prevYaw = this.yaw
    const P = CONFIG.player
    const mag = Math.min(1, Math.hypot(inp.x, inp.y))
    const fx = Math.sin(inp.camYaw), fz = Math.cos(inp.camYaw)
    // Camera-relative: forward = (fx, fz), right = (-fz, fx).
    const dirX = fx * inp.y - fz * inp.x, dirZ = fz * inp.y + fx * inp.x
    const dl = Math.hypot(dirX, dirZ)
    this.sprinting = inp.sprint && mag > 0.3 && !this.photo
    let target = inp.walk || mag < 0.55 ? P.walkSpeed : P.runSpeed
    if (this.sprinting) target = P.sprintSpeed
    if (this.photo) target = P.walkSpeed * 0.6
    if (this.interactT > 0) target = 0
    const depth = Math.max(0, t.waterAt(this.pos.x, this.pos.z) - t.height(this.pos.x, this.pos.z))
    this.wading = depth
    target *= 1 - clamp(depth / 1.3, 0, 0.65)
    if (t.surface(this.pos.x, this.pos.z) === 'snow') target *= 0.85
    const want = dl > 1e-3 ? target : 0
    const wx = dl > 1e-3 ? (dirX / dl) * want : 0, wz = dl > 1e-3 ? (dirZ / dl) * want : 0
    const accel = this.grounded ? P.acceleration : P.acceleration * P.airControl
    this.vel.x = damp(this.vel.x, wx, accel / 6, dt)
    this.vel.z = damp(this.vel.z, wz, accel / 6, dt)
    let faceYaw = this.yaw
    if (this.photo) faceYaw = inp.camYaw
    else if (want > 0.1) faceYaw = Math.atan2(wx, wz)
    const dy = angleDiff(this.yaw, faceYaw)
    this.turning = dy
    this.yaw += clamp(dy, -P.turnSpeed * dt, P.turnSpeed * dt)
    if (inp.jump && this.grounded && this.interactT <= 0) {
      this.vel.y = P.jumpSpeed
      this.grounded = false
      this.onJump?.()
    }
    this.vel.y += P.gravity * dt
    const nx = this.pos.x + this.vel.x * dt, nz = this.pos.z + this.vel.z * dt
    const hNew = t.height(nx, nz), hOld = t.height(this.pos.x, this.pos.z)
    const run = Math.hypot(nx - this.pos.x, nz - this.pos.z)
    const tooSteep = run > 1e-4 && (hNew - hOld) / run > 1.3
    const tooDeep = t.waterAt(nx, nz) - hNew > 1.25
    this.hint = tooDeep ? 'Water too deep to wade' : tooSteep ? 'Too steep to climb' : ''
    if (!tooSteep && !tooDeep && t.inBounds(nx, nz, 12)) { this.pos.x = nx; this.pos.z = nz }
    else { this.vel.x *= 0.2; this.vel.z *= 0.2 }
    const out = { x: 0, z: 0 }
    if (col.resolve(this.pos.x, this.pos.z, P.radius, out)) { this.pos.x = out.x; this.pos.z = out.z }
    for (const v of vehicles) {
      v.phys.footprint(this.footprints)
      for (const c of this.footprints) {
        const dx = this.pos.x - c.x, dz = this.pos.z - c.z, d = Math.hypot(dx, dz), min = c.r + P.radius
        if (d < min && d > 1e-4) { this.pos.x = c.x + (dx / d) * min; this.pos.z = c.z + (dz / d) * min }
      }
    }
    this.pos.y += this.vel.y * dt
    const ground = t.height(this.pos.x, this.pos.z)
    const wasAir = !this.grounded
    if (this.pos.y <= ground + 0.02 || (this.grounded && this.pos.y - ground < 0.4 && this.vel.y <= 0)) {
      if (wasAir && this.airTime > 0.2) { this.landed = true; this.landT = 0.28; this.onLand?.(clamp(-this.vel.y / 10, 0, 1)) }
      this.pos.y = ground
      this.vel.y = 0
      this.grounded = true
      this.airTime = 0
    } else {
      this.grounded = false
      this.airTime += dt
    }
    if (this.landT > 0) this.landT -= dt
    else this.landed = false
    this.speed = Math.hypot(this.vel.x, this.vel.z)
    if (this.interactT > 0) this.interactT -= dt
    if (this.grounded) {
      this.stepDist += this.speed * dt
      const stride = this.speed > 5 ? 1.7 : this.speed > 2.5 ? 1.35 : 0.8
      if (this.stepDist > stride) { this.stepDist = 0; this.onStep?.(ground) }
    }
  }

  nearestVehicle(vehicles: VehicleEntity[]): { v: VehicleEntity; d: number } | null {
    let best: { v: VehicleEntity; d: number } | null = null
    for (const v of vehicles) {
      const p = this.doorPoint(v, this.tmp)
      const d = Math.hypot(p.x - this.pos.x, p.z - this.pos.z)
      const dc = Math.hypot(v.phys.pos.x - this.pos.x, v.phys.pos.z - this.pos.z) - v.def.length * 0.3
      const dd = Math.min(d, dc)
      if (dd < 3.4 && (!best || dd < best.d)) best = { v, d: dd }
    }
    return best
  }

  private standLocal(v: VehicleEntity, out: THREE.Vector3): THREE.Vector3 {
    const g = v.visual.geom
    const z = g.doorHinge ? g.doorRearZ - 0.32 : g.seat.z
    return out.set(g.halfW + 0.5, g.minY, z)
  }

  doorPoint(v: VehicleEntity, out: THREE.Vector3): THREE.Vector3 {
    this.standLocal(v, out)
    v.visual.bodyGroup.updateWorldMatrix(true, false)
    return v.visual.bodyGroup.localToWorld(out)
  }

  beginEnter(v: VehicleEntity): void {
    this.mode = 'enter'
    this.vehicle = v
    this.phase = 'approach'
    this.phaseT = 0
    this.photo = false
  }

  beginExit(): void {
    if (!this.vehicle) return
    this.mode = 'exit'
    this.phase = this.vehicle.visual.door ? 'open' : 'climb'
    this.phaseT = 0
    this.setupClimb(false)
    if (this.vehicle.visual.door) this.onDoor?.(true)
  }

  private setupClimb(enter: boolean): void {
    const v = this.vehicle!
    const g = v.visual.geom
    const stand = this.standLocal(v, new THREE.Vector3())
    const seat = new THREE.Vector3(g.seat.x, g.seat.y - SIT_HIP, g.seat.z)
    this.local.from.copy(enter ? stand : seat)
    this.local.to.copy(enter ? seat : stand)
    this.local.yawFrom = enter ? -Math.PI / 2 : 0
    this.local.yawTo = enter ? 0 : -Math.PI / 2
  }

  /** Advance the scripted enter/exit sequence. Returns true while it is running. */
  stepSequence(dt: number, t: TerrainData): boolean {
    const v = this.vehicle
    if (!v) return false
    this.phaseT += dt
    const hasDoor = !!v.visual.door
    if (this.mode === 'enter') {
      if (this.phase === 'approach') {
        const target = this.doorPoint(v, new THREE.Vector3())
        const dx = target.x - this.pos.x, dz = target.z - this.pos.z
        const d = Math.hypot(dx, dz)
        this.prevPos.copy(this.pos)
        this.prevYaw = this.yaw
        if (d > 0.12 && this.phaseT < 3.5) {
          const sp = Math.min(CONFIG.player.walkSpeed * 1.15, d / dt)
          this.pos.x += (dx / d) * sp * dt
          this.pos.z += (dz / d) * sp * dt
          this.pos.y = t.height(this.pos.x, this.pos.z)
          this.speed = sp
          const dyaw = angleDiff(this.yaw, Math.atan2(dx, dz))
          this.yaw += clamp(dyaw, -8 * dt, 8 * dt)
          this.turning = dyaw
        } else {
          const vy = this.vehicleYaw(v) - Math.PI / 2
          const dyaw = angleDiff(this.yaw, vy)
          this.yaw += clamp(dyaw, -7 * dt, 7 * dt)
          this.speed = 0
          this.turning = dyaw
          if (Math.abs(dyaw) < 0.08 || this.phaseT > 4.2) {
            this.pos.copy(target)
            this.phase = hasDoor ? 'open' : 'climb'
            this.phaseT = 0
            this.setupClimb(true)
            v.visual.bodyGroup.add(this.rig.root)
            this.setLocal(this.local.from, this.local.yawFrom)
            if (hasDoor) this.onDoor?.(true)
          }
        }
        return true
      }
      if (this.phase === 'open') {
        v.visual.setDoor(smoothstep(0.2, 0.8, this.phaseT))
        this.setLocal(this.local.from, this.local.yawFrom)
        if (this.phaseT > 0.85) { this.phase = 'climb'; this.phaseT = 0 }
        return true
      }
      if (this.phase === 'climb') {
        const k = smoothstep(0, 1.15, this.phaseT)
        const p = new THREE.Vector3().lerpVectors(this.local.from, this.local.to, k)
        p.y += Math.sin(k * Math.PI) * 0.2
        this.setLocal(p, lerp(this.local.yawFrom, this.local.yawTo, smoothstep(0.3, 0.95, k)))
        if (this.phaseT > 1.2) {
          this.phaseT = 0
          if (hasDoor) { this.phase = 'close'; this.onDoor?.(false) } else this.finishEnter()
        }
        return true
      }
      if (this.phase === 'close') {
        v.visual.setDoor(1 - smoothstep(0.1, 0.5, this.phaseT))
        if (this.phaseT > 0.55) { v.visual.setDoor(0); this.finishEnter() }
        return true
      }
    }
    if (this.mode === 'exit') {
      if (this.phase === 'open') {
        v.visual.setDoor(smoothstep(0.05, 0.55, this.phaseT))
        if (this.phaseT > 0.6) { this.phase = 'climb'; this.phaseT = 0 }
        return true
      }
      if (this.phase === 'climb') {
        const k = smoothstep(0, 1.1, this.phaseT)
        const p = new THREE.Vector3().lerpVectors(this.local.from, this.local.to, k)
        p.y += Math.sin(k * Math.PI) * 0.2
        this.setLocal(p, lerp(this.local.yawFrom, this.local.yawTo, smoothstep(0.0, 0.6, k)))
        if (this.phaseT > 1.15) {
          this.detachFromVehicle(t)
          this.phaseT = 0
          if (hasDoor) this.phase = 'close'
          else this.finishExit()
        }
        return true
      }
      if (this.phase === 'close') {
        this.prevPos.copy(this.pos)
        this.prevYaw = this.yaw
        v.visual.setDoor(1 - smoothstep(0.15, 0.6, this.phaseT))
        if (this.phaseT > 0.62) { v.visual.setDoor(0); this.onDoor?.(false); this.finishExit() }
        return true
      }
    }
    return false
  }

  /** Abort an entry (e.g. the vehicle moved away). */
  cancel(t: TerrainData): void {
    if (this.mode !== 'enter') return
    if (this.rig.root.parent && this.phase !== 'approach') this.detachFromVehicle(t)
    this.vehicle?.visual.setDoor(0)
    this.finishExit()
  }

  private vehicleYaw(v: VehicleEntity): number {
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(v.phys.quat)
    return Math.atan2(f.x, f.z)
  }

  private setLocal(p: THREE.Vector3, yaw: number): void {
    this.rig.root.position.copy(p)
    this.rig.root.rotation.set(0, yaw, 0)
  }

  private detachFromVehicle(t: TerrainData): void {
    const v = this.vehicle!
    const world = this.rig.root.getWorldPosition(new THREE.Vector3())
    this.pos.set(world.x, t.height(world.x, world.z), world.z)
    this.prevPos.copy(this.pos)
    this.yaw = this.prevYaw = this.vehicleYaw(v) - Math.PI / 2
    this.rig.root.removeFromParent()
  }

  private finishEnter(): void {
    this.mode = 'drive'
    this.phase = 'none'
    this.setLocal(this.local.to, 0)
  }

  private finishExit(): void {
    this.mode = 'foot'
    this.phase = 'none'
    this.vehicle = null
    this.vel.set(0, 0, 0)
    this.grounded = true
  }

  get attached(): boolean {
    return (this.mode === 'enter' && this.phase !== 'approach') || this.mode === 'drive' || (this.mode === 'exit' && this.phase !== 'close')
  }

  get seated(): boolean {
    if (this.mode === 'drive') return true
    if (this.mode === 'enter') return (this.phase === 'climb' && this.phaseT > 0.3) || this.phase === 'close'
    if (this.mode === 'exit') return this.phase === 'open' || (this.phase === 'climb' && this.phaseT < 0.7)
    return false
  }

  get reaching(): boolean {
    return (this.mode === 'enter' && this.phase === 'open') || (this.mode === 'exit' && this.phase === 'close')
  }

  /** Update the visual rig (call once per rendered frame). */
  render(alpha: number, dt: number, scene: THREE.Object3D): void {
    const rig = this.rig
    if (!this.attached) {
      if (rig.root.parent !== scene) scene.add(rig.root)
      rig.root.position.lerpVectors(this.prevPos, this.pos, alpha)
      const yaw = this.prevYaw + angleDiff(this.prevYaw, this.yaw) * alpha
      rig.root.rotation.set(0, yaw, 0)
      if (this.landed) rig.root.position.y -= 0.06
    }
    const onFoot = this.mode === 'foot' || (this.mode === 'enter' && this.phase === 'approach')
    rig.update(dt, {
      speed: onFoot ? this.speed : 0,
      sprint: this.sprinting && this.mode === 'foot', grounded: this.grounded || this.mode !== 'foot', air: this.mode === 'foot' ? this.airTime : 0,
      turning: this.turning, seated: this.seated, photo: this.photo && this.mode === 'foot',
      reach: this.reaching, interact: this.interactT > 0, driving: this.mode === 'drive', landed: this.landed,
    })
  }
}
