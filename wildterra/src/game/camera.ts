import * as THREE from 'three'
import { CONFIG } from './config'
import { angleDiff, clamp, damp, lerp, smoothstep } from './noise'
import type { ColliderHash } from './scatter'
import type { TerrainData } from './terrain'
import type { VehicleGeom } from './vehicle'

export type VehicleCam = 'chase' | 'far' | 'cockpit' | 'hood' | 'bumper' | 'cinematic'
export const VEHICLE_CAMS: VehicleCam[] = ['chase', 'far', 'cockpit', 'hood', 'bumper', 'cinematic']
export const VEHICLE_CAM_NAMES: Record<VehicleCam, string> = {
  chase: 'Chase camera', far: 'Far chase', cockpit: 'Cockpit view', hood: 'Hood camera', bumper: 'Bumper camera', cinematic: 'Cinematic',
}
const FOOT_PRESETS = [
  { name: 'Explorer camera', dist: 1, height: 0, shoulder: 0.42 },
  { name: 'Over-the-shoulder', dist: 0.55, height: 0.08, shoulder: 0.62 },
  { name: 'Wide landscape', dist: 1.7, height: 0.45, shoulder: 0 },
]

export type CameraFrame = {
  mode: 'foot' | 'vehicle' | 'photo'
  /** Character root (world) for foot/photo, or vehicle origin for vehicle mode. */
  target: THREE.Vector3
  eye?: THREE.Vector3
  vehicleQuat?: THREE.Quaternion
  geom?: VehicleGeom
  vehicleVel?: THREE.Vector3
  look: { x: number; y: number }
  zoom: number
  terrain: TerrainData
  colliders: ColliderHash
  /** Whether the player is actively steering the camera (suppresses auto-align). */
  moving: boolean
  /** Character yaw: used to re-centre behind the explorer after exiting a vehicle. */
  heading?: number
}

/**
 * Third-person follow camera with orbit, wheel zoom, terrain/obstacle collision, six vehicle views,
 * a first-person photo camera and blended transitions between every mode.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera
  yaw = 0
  pitch = 0.22
  footPreset = 0
  vehicleCam: VehicleCam = 'chase'
  photoFov = 50
  private zoomK = 1
  private pivot = new THREE.Vector3()
  private hasPivot = false
  private dist = 4.6
  private lookIdle = 10
  private orbitYaw = 0
  private orbitPitch = 0
  private blendFrom = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 58 }
  private blendT = 1
  private blendDur = 1
  private lastKey = ''
  private cine = { pos: new THREE.Vector3(), valid: false }
  private shake = 0
  private tmp = { v: new THREE.Vector3(), w: new THREE.Vector3(), m: new THREE.Matrix4(), q: new THREE.Quaternion() }

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(CONFIG.camera.fov, aspect, 0.08, 2600)
  }

  get footPresetName(): string { return FOOT_PRESETS[this.footPreset].name }
  get isCockpit(): boolean { return this.lastKey === 'vehicle:cockpit' }

  cycleFoot(): string {
    this.footPreset = (this.footPreset + 1) % FOOT_PRESETS.length
    return this.footPresetName
  }

  cycleVehicle(): string {
    this.vehicleCam = VEHICLE_CAMS[(VEHICLE_CAMS.indexOf(this.vehicleCam) + 1) % VEHICLE_CAMS.length]
    this.orbitYaw = this.orbitPitch = 0
    this.cine.valid = false
    return VEHICLE_CAM_NAMES[this.vehicleCam]
  }

  addShake(amount: number): void { this.shake = Math.min(1, this.shake + amount) }

  /** Snap instantly (after teleport / region load). */
  snap(target: THREE.Vector3, yaw: number): void {
    this.yaw = yaw
    this.pitch = 0.22
    this.pivot.copy(target)
    this.hasPivot = true
    this.blendT = 1
    this.lastKey = ''
    this.cine.valid = false
  }

  private startBlend(dur: number): void {
    this.blendFrom.pos.copy(this.camera.position)
    this.blendFrom.quat.copy(this.camera.quaternion)
    this.blendFrom.fov = this.camera.fov
    this.blendT = 0
    this.blendDur = dur
  }

  update(dt: number, f: CameraFrame): void {
    const C = CONFIG.camera
    const key = f.mode === 'vehicle' ? `vehicle:${this.vehicleCam}` : f.mode === 'photo' ? 'photo' : `foot:${this.footPreset}`
    if (key !== this.lastKey) {
      const wasVehicle = this.lastKey.startsWith('vehicle'), isVehicle = key.startsWith('vehicle')
      if (this.lastKey) this.startBlend(wasVehicle !== isVehicle ? 1.1 : 0.55)
      if (wasVehicle && !isVehicle && f.heading !== undefined) { this.yaw = f.heading; this.pitch = 0.2 }
      if (!wasVehicle && isVehicle && f.vehicleQuat) {
        const fw = this.tmp.v.set(0, 0, 1).applyQuaternion(f.vehicleQuat)
        this.yaw = Math.atan2(fw.x, fw.z)
        this.pitch = 0.16
      }
      this.lastKey = key
    }
    const look = f.look
    if (Math.abs(look.x) + Math.abs(look.y) > 1e-5) this.lookIdle = 0
    else this.lookIdle += dt
    this.zoomK = clamp(this.zoomK * Math.pow(1.12, f.zoom), C.minDistance / C.distance, C.maxDistance / C.distance)
    let fov = C.fov
    const cam = this.camera
    if (f.mode === 'photo') {
      this.yaw -= look.x
      this.pitch = clamp(this.pitch + look.y, -1.2, 1.2)
      this.photoFov = clamp(this.photoFov + f.zoom * 4, 18, 75)
      fov = this.photoFov
      const eye = f.eye ?? f.target
      cam.position.copy(eye)
      const dir = this.tmp.v.set(Math.sin(this.yaw) * Math.cos(this.pitch), -Math.sin(this.pitch), Math.cos(this.yaw) * Math.cos(this.pitch))
      cam.lookAt(this.tmp.w.copy(eye).add(dir))
      this.pivot.copy(f.target).y += C.height
    } else if (f.mode === 'foot') {
      const P = FOOT_PRESETS[this.footPreset]
      this.yaw -= look.x
      this.pitch = clamp(this.pitch + look.y, -0.7, 1.2)
      const want = this.tmp.v.copy(f.target)
      want.y += C.height + P.height
      if (!this.hasPivot) { this.pivot.copy(want); this.hasPivot = true }
      this.pivot.x = damp(this.pivot.x, want.x, C.follow * 1.6, dt)
      this.pivot.z = damp(this.pivot.z, want.z, C.follow * 1.6, dt)
      this.pivot.y = damp(this.pivot.y, want.y, C.follow, dt)
      const target = C.distance * P.dist * this.zoomK
      this.place(dt, target, P.shoulder * clamp(this.zoomK, 0.5, 1.2), f, 0.3)
    } else {
      this.vehicleUpdate(dt, f)
      fov = this.vehicleCam === 'cockpit' ? 66 : this.vehicleCam === 'bumper' || this.vehicleCam === 'hood' ? 70 : C.fov + clamp((f.vehicleVel?.length() ?? 0) * 0.35, 0, 10)
      if (this.vehicleCam === 'cinematic') fov = clamp(1100 / Math.max(8, cam.position.distanceTo(f.target)), 18, 55)
    }
    // Shake (impacts, rough terrain).
    if (this.shake > 0.001) {
      const s = this.shake * 0.06
      cam.position.x += (Math.random() - 0.5) * s
      cam.position.y += (Math.random() - 0.5) * s
      this.shake = damp(this.shake, 0, 6, dt)
    }
    if (this.blendT < 1) {
      this.blendT = Math.min(1, this.blendT + dt / this.blendDur)
      const k = smoothstep(0, 1, this.blendT)
      cam.position.lerpVectors(this.blendFrom.pos, cam.position, k)
      cam.quaternion.slerpQuaternions(this.blendFrom.quat, cam.quaternion, k)
      fov = lerp(this.blendFrom.fov, fov, k)
    }
    if (Math.abs(cam.fov - fov) > 0.01) { cam.fov = fov; cam.updateProjectionMatrix() }
  }

  /** Orbit placement around `this.pivot` with collision avoidance. */
  private place(dt: number, wantDist: number, shoulder: number, f: CameraFrame, minClear: number): void {
    const cam = this.camera
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch)
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw)
    // Shoulder offset to the right of the view direction.
    const base = this.tmp.w.set(this.pivot.x - fz * shoulder, this.pivot.y, this.pivot.z + fx * shoulder)
    let d = wantDist
    // Collision: march from the pivot outwards; stop before terrain, trees and rocks.
    const steps = 12
    for (let i = 1; i <= steps; i++) {
      const t = (wantDist * i) / steps
      const x = base.x - fx * cp * t, z = base.z - fz * cp * t, y = base.y + sp * t
      const ground = f.terrain.height(x, z) + minClear
      let hit = y < ground
      if (!hit) f.colliders.query(x, z, 0.5, c => {
        if (c.kind === 'vehicle') return
        if (Math.hypot(x - c.x, z - c.z) < c.r + 0.3 && y < f.terrain.height(c.x, c.z) + (c.kind === 'rock' ? c.r * 1.6 : 9)) hit = true
      })
      if (hit) { d = Math.max(0.8, (wantDist * (i - 1)) / steps); break }
    }
    // Pull in fast, ease out slowly.
    this.dist = d < this.dist ? damp(this.dist, d, 18, dt) : damp(this.dist, d, 3, dt)
    const x = base.x - fx * cp * this.dist, z = base.z - fz * cp * this.dist
    let y = base.y + sp * this.dist
    y = Math.max(y, f.terrain.height(x, z) + minClear)
    cam.position.set(x, y, z)
    cam.lookAt(base.x + fx * 2, base.y - sp * 0.6 + 0.05, base.z + fz * 2)
  }

  private vehicleUpdate(dt: number, f: CameraFrame): void {
    const cam = this.camera
    const g = f.geom!
    const q = f.vehicleQuat!
    const fw = this.tmp.v.set(0, 0, 1).applyQuaternion(q)
    const vYaw = Math.atan2(fw.x, fw.z)
    const local = (x: number, y: number, z: number, out: THREE.Vector3) => out.set(x, y, z).applyQuaternion(q).add(f.target)
    const mode = this.vehicleCam
    if (mode === 'chase' || mode === 'far') {
      this.yaw -= f.look.x
      this.pitch = clamp(this.pitch + f.look.y, -0.3, 1.1)
      // Swing back behind the vehicle when the player is not steering the camera.
      const vel = f.vehicleVel ?? new THREE.Vector3()
      const sp = Math.hypot(vel.x, vel.z)
      if (this.lookIdle > 1.2 && sp > 1.5) {
        const moveYaw = vel.x * fw.x + vel.z * fw.z < 0 ? vYaw : Math.atan2(vel.x, vel.z)
        this.yaw += angleDiff(this.yaw, moveYaw) * (1 - Math.exp(-dt * 2.2))
        this.pitch = damp(this.pitch, 0.16, 1.5, dt)
      }
      const want = local(0, g.maxY + 0.35, 0, new THREE.Vector3())
      if (!this.hasPivot) { this.pivot.copy(want); this.hasPivot = true }
      this.pivot.x = damp(this.pivot.x, want.x, 14, dt)
      this.pivot.z = damp(this.pivot.z, want.z, 14, dt)
      this.pivot.y = damp(this.pivot.y, want.y, 7, dt)
      const dist = (g.L * 1.15 + 2.2) * (mode === 'far' ? 1.75 : 1) * this.zoomK
      this.place(dt, dist, 0, f, 0.5)
      return
    }
    if (mode === 'cinematic') {
      const vel = f.vehicleVel ?? new THREE.Vector3()
      if (!this.cine.valid || this.cine.pos.distanceTo(f.target) > 55) {
        const dir = vel.lengthSq() > 4 ? this.tmp.w.copy(vel).setY(0).normalize() : this.tmp.w.copy(fw).setY(0).normalize()
        const side = Math.random() < 0.5 ? 1 : -1
        const x = f.target.x + dir.x * 32 - dir.z * 11 * side
        const z = f.target.z + dir.z * 32 + dir.x * 11 * side
        this.cine.pos.set(x, f.terrain.height(x, z) + 1.6 + Math.random() * 3, z)
        this.cine.valid = true
        this.blendT = 1
      }
      cam.position.copy(this.cine.pos)
      cam.lookAt(f.target.x, f.target.y + g.maxY * 0.5, f.target.z)
      this.pivot.copy(f.target)
      return
    }
    // Mounted cameras: fixed to the body with limited free-look.
    this.orbitYaw = clamp(this.orbitYaw - f.look.x, -1.9, 1.9)
    this.orbitPitch = clamp(this.orbitPitch + f.look.y, -0.5, 0.6)
    if (this.lookIdle > 2) { this.orbitYaw = damp(this.orbitYaw, 0, 3, dt); this.orbitPitch = damp(this.orbitPitch, 0, 3, dt) }
    const eye = new THREE.Vector3()
    if (mode === 'cockpit') local(g.seat.x - 0.02, g.hoodY + 0.36, g.seat.z + 0.02, eye)
    else if (mode === 'hood') local(0, g.hoodY + 0.55, g.seat.z + (g.frontZ - g.seat.z) * 0.8, eye)
    else local(0, g.wheelY + g.wheelR * 0.4, g.frontZ + 0.12, eye)
    cam.position.copy(eye)
    const dirL = this.tmp.w.set(Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch), -Math.sin(this.orbitPitch) - 0.04, Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch))
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    const dirW = dirL.applyQuaternion(q)
    this.tmp.m.lookAt(new THREE.Vector3(), dirW, up)
    cam.quaternion.setFromRotationMatrix(this.tmp.m)
    this.pivot.copy(eye)
    this.yaw = vYaw
  }
}
