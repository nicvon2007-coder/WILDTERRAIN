import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { clamp, damp } from './noise'

/**
 * Studio scene for the garage and wardrobe: a turntable on a lit expedition-hangar floor.
 * Drag (mouse or touch) to orbit; wheel or pinch to zoom; idle auto-rotation.
 */
export class Showroom {
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(35, 1, 0.1, 200)
  readonly turntable = new THREE.Group()
  private subject: THREE.Object3D | null = null
  private frame = { radius: 3, height: 1, dist: 9 }
  yaw = 0.7
  pitch = 0.18
  private zoom = 1
  private idle = 0
  private env: THREE.Texture
  private key: THREE.DirectionalLight

  constructor(renderer: THREE.WebGLRenderer) {
    const pm = new THREE.PMREMGenerator(renderer)
    this.env = pm.fromScene(new RoomEnvironment(), 0.04).texture
    pm.dispose()
    this.scene.environment = this.env
    this.scene.environmentIntensity = 0.55
    this.scene.background = new THREE.Color('#15171a')
    this.scene.fog = new THREE.Fog('#15171a', 18, 48)
    // Floor: dark polished concrete with a lit turntable disc.
    const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 64), new THREE.MeshStandardMaterial({ color: '#2a2c2f', roughness: 0.55, metalness: 0.1 }))
    floor.rotation.x = -Math.PI / 2
    floor.receiveShadow = true
    this.scene.add(floor)
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 4.3, 0.08, 72), new THREE.MeshStandardMaterial({ color: '#3a3d41', roughness: 0.35, metalness: 0.4 }))
    disc.position.y = 0.04
    disc.receiveShadow = true
    this.turntable.add(disc)
    const ring = new THREE.Mesh(new THREE.TorusGeometry(4.25, 0.025, 8, 96), new THREE.MeshBasicMaterial({ color: '#f2a33a' }))
    ring.rotation.x = Math.PI / 2
    ring.position.y = 0.085
    this.scene.add(ring)
    this.scene.add(this.turntable)
    // Back wall panels.
    const wallMat = new THREE.MeshStandardMaterial({ color: '#202225', roughness: 0.8 })
    for (let i = -3; i <= 3; i++) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(3.6, 7, 0.2), wallMat)
      const a = i * 0.32
      p.position.set(Math.sin(a) * 14, 3.5, -Math.cos(a) * 14)
      p.lookAt(0, 3.5, 0)
      this.scene.add(p)
      const strip = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.05, 0.05), new THREE.MeshBasicMaterial({ color: '#d9d2c3' }))
      strip.position.copy(p.position).multiplyScalar(0.985).setY(6.2)
      strip.lookAt(0, 6.2, 0)
      this.scene.add(strip)
    }
    this.key = new THREE.DirectionalLight('#fff4e6', 2.6)
    this.key.position.set(6, 10, 5)
    this.key.castShadow = true
    this.key.shadow.mapSize.set(1024, 1024)
    const sc = this.key.shadow.camera
    sc.left = sc.bottom = -6
    sc.right = sc.top = 6
    sc.near = 1
    sc.far = 30
    this.key.shadow.bias = -0.0005
    this.scene.add(this.key)
    const rim = new THREE.DirectionalLight('#9fc4ff', 1.4)
    rim.position.set(-7, 5, -6)
    this.scene.add(rim)
    this.scene.add(new THREE.HemisphereLight('#c9d4e0', '#2b2620', 0.6))
  }

  /** Show an object on the turntable; frame = bounding radius and centre height (m). */
  setSubject(obj: THREE.Object3D | null, radius = 3, height = 1): void {
    if (this.subject) this.turntable.remove(this.subject)
    this.subject = obj
    if (obj) {
      this.turntable.add(obj)
      obj.traverse(o => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true } })
    }
    this.frame = { radius, height, dist: radius * 2.9 + 1 }
    this.zoom = 1
  }

  drag(dx: number, dy: number): void {
    this.yaw -= dx * 0.008
    this.pitch = clamp(this.pitch + dy * 0.005, -0.05, 0.9)
    this.idle = 0
  }

  wheel(steps: number): void {
    this.zoom = clamp(this.zoom * Math.pow(1.1, steps), 0.45, 1.6)
  }

  update(dt: number, aspect: number): void {
    this.idle += dt
    if (this.idle > 3) this.yaw += dt * 0.18
    const d = this.frame.dist * this.zoom * (aspect < 1 ? 1.5 : 1)
    const target = new THREE.Vector3(0, this.frame.height, 0)
    const want = new THREE.Vector3(Math.sin(this.yaw) * Math.cos(this.pitch) * d, this.frame.height + Math.sin(this.pitch) * d, Math.cos(this.yaw) * Math.cos(this.pitch) * d)
    want.y = Math.max(0.3, want.y)
    this.camera.position.x = damp(this.camera.position.x, want.x, 8, dt)
    this.camera.position.y = damp(this.camera.position.y, want.y, 8, dt)
    this.camera.position.z = damp(this.camera.position.z, want.z, 8, dt)
    // Offset the look target slightly so the subject sits left of the side panel on wide screens.
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw))
    this.camera.lookAt(target.addScaledVector(right, aspect > 1.2 ? d * 0.16 : 0))
    this.camera.aspect = aspect
    this.camera.updateProjectionMatrix()
  }

  dispose(): void {
    this.env.dispose()
  }
}
