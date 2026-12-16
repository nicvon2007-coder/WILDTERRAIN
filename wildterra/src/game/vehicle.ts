import * as THREE from 'three'
import { FINISHES, PAINTS, RIMS, type BiomeId, type Surface, type VehicleConfig, type VehicleDef } from './data'
import { clamp, lerp, smoothstep } from './noise'
import type { TerrainData } from './terrain'
import type { ColliderHash } from './scatter'

const SURF_MU: Record<Surface, number> = { road: 1.0, dirt: 0.86, grass: 0.8, rock: 0.92, mud: 0.52, sand: 0.66, snow: 0.47 }
const SURF_DRAG: Record<Surface, number> = { road: 0.012, dirt: 0.025, grass: 0.04, rock: 0.03, mud: 0.2, sand: 0.14, snow: 0.09 }

type WheelVis = { steer: THREE.Group; spin: THREE.Mesh; x: number; y: number; z: number; r: number; front: boolean }

/** Metrics derived from the normalized GLB once it is placed in the vehicle frame (metres). */
export type VehicleGeom = {
  L: number; halfW: number; minY: number; maxY: number; hoodY: number; frontZ: number; rearZ: number
  roofZ0: number; roofZ1: number; seat: THREE.Vector3; doorHinge: THREE.Vector3 | null; doorRearZ: number
  wheelR: number; wheelY: number; track: number; axleF: number; axleR: number
}

function makeGlowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = c.height = 64
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grad.addColorStop(0, 'rgba(255,255,255,1)')
  grad.addColorStop(0.25, 'rgba(255,255,255,0.6)')
  grad.addColorStop(1, 'rgba(255,255,255,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 64, 64)
  return new THREE.CanvasTexture(c)
}
let glowTex: THREE.CanvasTexture | undefined

/** Paint shader: retints bright, low-saturation texels and gives them the chosen finish. */
function paintMaterial(src: THREE.MeshStandardMaterial) {
  const mat = src.clone()
  mat.side = THREE.DoubleSide
  mat.roughness = 0.6
  mat.metalness = 0.1
  const u = {
    uPaint: { value: new THREE.Color('#e6e4dc') }, uPaintRough: { value: 0.3 }, uPaintMetal: { value: 0.05 },
    uDirt: { value: 0 }, uDirtColor: { value: new THREE.Color('#4a3d30') }, uDirtTop: { value: 0.8 }, uClipY: { value: 1e5 },
  }
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, u)
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vLocal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocal = position;')
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec3 vLocal; uniform vec3 uPaint, uDirtColor; uniform float uPaintRough, uPaintMetal, uDirt, uDirtTop, uClipY;
      float vh(vec3 p){ return fract(sin(dot(p, vec3(12.9898,78.233,37.719))) * 43758.5453); }`)
      .replace('#include <map_fragment>', `
        if (vLocal.y > uClipY) discard;
        float paintMask = 0.0; float glassMask = 0.0;
        #ifdef USE_MAP
          vec4 texelColor = texture2D( map, vMapUv );
          vec3 tc = texelColor.rgb;
          float mx = max(tc.r, max(tc.g, tc.b)), mn = min(tc.r, min(tc.g, tc.b));
          float lum = dot(tc, vec3(0.299, 0.587, 0.114));
          float sat = (mx - mn) / max(mx, 1e-3);
          paintMask = smoothstep(0.38, 0.52, lum) * (1.0 - smoothstep(0.21, 0.3, sat));
          glassMask = (1.0 - smoothstep(0.05, 0.12, lum)) * (1.0 - smoothstep(0.1, 0.3, sat));
          vec3 painted = uPaint * clamp(lum / 0.72, 0.35, 1.15);
          tc = mix(tc, painted, paintMask);
          float dn = vh(floor(vLocal * 9.0)) * 0.5 + 0.5;
          float dirt = uDirt * (1.0 - smoothstep(uDirtTop - 0.6, uDirtTop, vLocal.y + dn * 0.35));
          tc = mix(tc, uDirtColor * (0.7 + 0.3 * dn), clamp(dirt, 0.0, 0.85));
          paintMask *= 1.0 - clamp(dirt, 0.0, 1.0);
          diffuseColor *= vec4(tc, texelColor.a);
        #endif`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, uPaintRough, paintMask); roughnessFactor = mix(roughnessFactor, 0.12, glassMask);')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, uPaintMetal, paintMask);')
  }
  mat.customProgramCacheKey = () => 'wt-paint'
  return { mat, u }
}

function rimMaterial(src: THREE.MeshStandardMaterial) {
  const mat = src.clone()
  mat.roughness = 0.75
  mat.metalness = 0.1
  const u = { uRim: { value: new THREE.Color('#202020') }, uRimMetal: { value: 0.3 } }
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, u)
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float aRim; varying float vRim;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRim = aRim;')
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vRim; uniform vec3 uRim; uniform float uRimMetal;')
      .replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 texelColor = texture2D( map, vMapUv );
          float lum = dot(texelColor.rgb, vec3(0.299, 0.587, 0.114));
          float rim = smoothstep(0.4, 0.6, vRim);
          vec3 tinted = uRim * clamp(0.35 + lum * 2.2, 0.3, 1.25);
          diffuseColor *= vec4(mix(texelColor.rgb, tinted, rim), texelColor.a);
        #endif`)
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix(metalnessFactor, uRimMetal, smoothstep(0.4, 0.6, vRim));')
  }
  mat.customProgramCacheKey = () => 'wt-rim'
  return { mat, u }
}

/**
 * Visual vehicle: the GLB in a forward=+Z / left=+X frame with wheels and the driver door split
 * into separately animated meshes, paint/finish/rim shaders, accessories, lights and a cockpit.
 */
export class VehicleVisual {
  readonly root = new THREE.Group()
  readonly bodyGroup = new THREE.Group()
  readonly wheels: WheelVis[] = []
  readonly geom: VehicleGeom
  door: { pivot: THREE.Group; mesh: THREE.Mesh } | null = null
  private paint: ReturnType<typeof paintMaterial>['u']
  private rim: ReturnType<typeof rimMaterial>['u']
  private accessories = new THREE.Group()
  readonly headlights: THREE.SpotLight[] = []
  private glows: THREE.Sprite[] = []
  private tails: THREE.Sprite[] = []
  private barGlow: THREE.Sprite[] = []
  readonly cockpit = new THREE.Group()
  private steeringWheel = new THREE.Group()
  private gauge: { canvas: HTMLCanvasElement; tex: THREE.CanvasTexture; last: string }
  private bodyMesh: THREE.Mesh
  config!: VehicleConfig

  constructor(readonly def: VehicleDef, gltfRoot: THREE.Object3D, withLights: boolean) {
    gltfRoot.updateMatrixWorld(true)
    let src: THREE.Mesh | undefined
    gltfRoot.traverse(o => { if (!src && (o as THREE.Mesh).isMesh) src = o as THREE.Mesh })
    const L = def.length
    const yaw = def.long === 'z' ? (def.front === 1 ? 0 : Math.PI) : def.front === 1 ? -Math.PI / 2 : Math.PI / 2
    const geo = src!.geometry.clone().applyMatrix4(src!.matrixWorld).toNonIndexed()
    geo.rotateY(yaw)
    geo.scale(L, L, L)
    geo.computeBoundingBox()
    const bb = geo.boundingBox!
    const w = def.wheel
    const track = (w.outer - w.width / 2) * L
    const wy = w.y * L, wr = w.r * L
    const axleF = w.front * def.front * L, axleR = w.rear * def.front * L
    const centres = [
      { x: track, z: axleF, front: true }, { x: -track, z: axleF, front: true },
      { x: track, z: axleR, front: false }, { x: -track, z: axleR, front: false },
    ]
    // ---- split triangles
    const pos = geo.getAttribute('position') as THREE.BufferAttribute
    const triCount = pos.count / 3
    const owner = new Int8Array(triCount).fill(-1)
    const inner = (w.outer - w.width) * L, outer = w.outer * L * 1.1
    for (let t = 0; t < triCount; t++) {
      for (let c = 0; c < 4; c++) {
        const ce = centres[c]
        let ok = true
        for (let k = 0; k < 3; k++) {
          const v = t * 3 + k
          const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v)
          if (Math.sign(x) !== Math.sign(ce.x) || Math.abs(x) < inner || Math.abs(x) > outer || Math.hypot(y - wy, z - ce.z) > wr * 1.04) { ok = false; break }
        }
        if (ok) { owner[t] = c; break }
      }
    }
    // Door triangles: outer skin on the driver (+X) side between the door's front/back edges.
    const halfW = Math.max(bb.max.x, -bb.min.x)
    let doorZ0 = 0, doorZ1 = 0, doorY0 = 0, doorY1 = 0
    if (def.door) {
      const za = def.door.a * def.front * L, zb = def.door.b * def.front * L
      doorZ0 = Math.min(za, zb); doorZ1 = Math.max(za, zb)
      doorY0 = def.door.y0 * L; doorY1 = def.door.y1 * L
      for (let t = 0; t < triCount; t++) {
        if (owner[t] !== -1) continue
        let ok = true
        for (let k = 0; k < 3; k++) {
          const v = t * 3 + k
          const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v)
          if (x < halfW * 0.72 || z < doorZ0 || z > doorZ1 || y < doorY0 || y > doorY1) { ok = false; break }
        }
        if (ok) owner[t] = 4
      }
    }
    const extract = (id: number, origin: THREE.Vector3, rimFor?: { r: number }) => {
      const attrs = Object.keys(geo.attributes)
      const out = new THREE.BufferGeometry()
      const data: Record<string, number[]> = {}
      for (const a of attrs) data[a] = []
      const rim: number[] = []
      for (let t = 0; t < triCount; t++) {
        if (owner[t] !== id) continue
        for (let k = 0; k < 3; k++) {
          const v = t * 3 + k
          for (const a of attrs) {
            const at = geo.getAttribute(a) as THREE.BufferAttribute
            for (let c = 0; c < at.itemSize; c++) {
              let val = at.array[v * at.itemSize + c] as number
              if (a === 'position') val -= c === 0 ? origin.x : c === 1 ? origin.y : origin.z
              data[a].push(val)
            }
          }
          if (rimFor) {
            const y = pos.getY(v) - wy, z = pos.getZ(v) - origin.z
            rim.push(Math.hypot(y, z) < rimFor.r * 0.6 ? 1 : 0)
          }
        }
      }
      for (const a of attrs) out.setAttribute(a, new THREE.Float32BufferAttribute(data[a], (geo.getAttribute(a) as THREE.BufferAttribute).itemSize))
      if (rimFor) out.setAttribute('aRim', new THREE.Float32BufferAttribute(rim, 1))
      out.computeBoundingSphere()
      return out
    }
    const srcMat = src!.material as THREE.MeshStandardMaterial
    const paint = paintMaterial(srcMat)
    const rim = rimMaterial(srcMat)
    this.paint = paint.u
    this.rim = rim.u
    const bodyGeo = extract(-1, new THREE.Vector3())
    this.bodyMesh = new THREE.Mesh(bodyGeo, paint.mat)
    this.bodyMesh.castShadow = true
    this.bodyMesh.receiveShadow = true
    this.bodyGroup.add(this.bodyMesh)
    this.root.add(this.bodyGroup)
    centres.forEach((ce, c) => {
      const o = new THREE.Vector3(ce.x, wy, ce.z)
      const g = extract(c, o, { r: wr })
      const spin = new THREE.Mesh(g, rim.mat)
      spin.castShadow = true
      const steer = new THREE.Group()
      steer.position.copy(o)
      steer.add(spin)
      this.root.add(steer)
      this.wheels.push({ steer, spin, x: ce.x, y: wy, z: ce.z, r: wr, front: ce.front })
    })
    if (def.door) {
      const hinge = new THREE.Vector3(halfW * 0.9, (doorY0 + doorY1) / 2, doorZ1)
      const dg = extract(4, hinge)
      const mesh = new THREE.Mesh(dg, paint.mat)
      mesh.castShadow = true
      const pivot = new THREE.Group()
      pivot.position.copy(hinge)
      pivot.add(mesh)
      this.bodyGroup.add(pivot)
      this.door = { pivot, mesh }
    }
    // ---- metrics
    let hood = -1e9, roofZ0 = 1e9, roofZ1 = -1e9
    const ys: number[] = []
    for (let v = 0; v < pos.count; v++) {
      const y = pos.getY(v), z = pos.getZ(v), x = pos.getX(v)
      if (z > axleF - 0.1 && Math.abs(x) < halfW * 0.6) ys.push(y)
      if (y > bb.max.y - 0.25 * L * 0.2 && Math.abs(x) < halfW * 0.7) { roofZ0 = Math.min(roofZ0, z); roofZ1 = Math.max(roofZ1, z) }
    }
    ys.sort((a, b) => a - b)
    hood = ys.length ? ys[Math.floor(ys.length * 0.8)] : bb.max.y * 0.3
    const seat = new THREE.Vector3(def.seat.w * L, def.seat.y * L, def.seat.l * def.front * L)
    this.geom = {
      L, halfW, minY: bb.min.y, maxY: bb.max.y, hoodY: hood, frontZ: bb.max.z, rearZ: bb.min.z,
      roofZ0, roofZ1, seat, doorHinge: this.door ? this.door.pivot.position.clone() : null, doorRearZ: doorZ0,
      wheelR: wr, wheelY: wy, track, axleF, axleR,
    }
    paint.u.uDirtTop.value = wy + wr * 2.2
    this.root.add(this.accessories)
    // ---- lights
    glowTex ??= makeGlowTexture()
    const hx = halfW * 0.68, hy = wy + wr * 1.45, hz = bb.max.z - 0.12
    for (const sx of [1, -1]) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xfff2d8, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }))
      sp.position.set(sx * hx, hy, hz + 0.05)
      sp.scale.setScalar(0.7)
      this.root.add(sp)
      this.glows.push(sp)
      const tl = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xff2a1a, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }))
      tl.position.set(sx * halfW * 0.8, hy + 0.1, bb.min.z + 0.02)
      tl.scale.setScalar(0.45)
      this.root.add(tl)
      this.tails.push(tl)
      if (withLights) {
        const s = new THREE.SpotLight(0xfff0d8, 0, 90, 0.55, 0.5, 1.2)
        s.position.set(sx * hx, hy, hz)
        s.target.position.set(sx * hx * 0.6, hy - 1.5, hz + 20)
        this.root.add(s, s.target)
        this.headlights.push(s)
      }
    }
    // ---- cockpit (dashboard, gauges, steering wheel, A-pillars) for the interior camera
    this.gauge = this.buildCockpit()
  }

  private buildCockpit() {
    const g = this.geom
    const dashMat = new THREE.MeshStandardMaterial({ color: 0x1d1e20, roughness: 0.85 })
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x2a2b2e, roughness: 0.6, metalness: 0.2 })
    const dashY = g.hoodY + 0.02, dashZ = g.seat.z + 0.75
    const dash = new THREE.Mesh(new THREE.BoxGeometry(g.halfW * 1.75, 0.22, 0.5), dashMat)
    dash.position.set(0, dashY - 0.08, dashZ + 0.15)
    // Gauge cluster with a live canvas.
    const canvas = document.createElement('canvas')
    canvas.width = 512; canvas.height = 192
    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    const cluster = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.16), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }))
    cluster.position.set(g.seat.x, dashY + 0.06, dashZ - 0.08)
    cluster.rotation.set(-0.35, Math.PI, 0)
    cluster.rotation.order = 'YXZ'
    cluster.rotation.set(-0.35, Math.PI, 0)
    const hoodBin = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.06, 0.22), dashMat)
    hoodBin.position.set(g.seat.x, dashY + 0.12, dashZ + 0.0)
    // Steering wheel.
    const rimG = new THREE.TorusGeometry(0.19, 0.02, 10, 36)
    const wheel = new THREE.Mesh(rimG, trimMat)
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 16).rotateX(Math.PI / 2), trimMat)
    const spokeG = new THREE.BoxGeometry(0.36, 0.025, 0.02)
    const spoke = new THREE.Mesh(spokeG, trimMat)
    const spoke2 = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.18, 0.02), trimMat)
    spoke2.position.y = -0.09
    this.steeringWheel.add(wheel, hub, spoke, spoke2)
    const col = new THREE.Group()
    col.position.set(g.seat.x, dashY - 0.02, dashZ - 0.28)
    col.rotation.x = -0.45
    col.add(this.steeringWheel)
    // A-pillars and roof header frame the view.
    const pillarH = 0.75
    const pillars: THREE.Mesh[] = []
    for (const sx of [1, -1]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.07, pillarH, 0.09), dashMat)
      p.position.set(sx * g.halfW * 0.86, dashY + pillarH / 2 - 0.02, dashZ + 0.25)
      p.rotation.x = -0.45
      pillars.push(p)
    }
    const header = new THREE.Mesh(new THREE.BoxGeometry(g.halfW * 1.8, 0.1, 0.4), dashMat)
    header.position.set(0, dashY + 0.72, dashZ - 0.05)
    const mirror = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.06, 0.02), trimMat)
    mirror.position.set(0, dashY + 0.6, dashZ + 0.05)
    this.cockpit.add(dash, cluster, hoodBin, col, ...pillars, header, mirror)
    this.cockpit.visible = false
    this.bodyGroup.add(this.cockpit)
    return { canvas, tex, last: '' }
  }

  applyConfig(cfg: VehicleConfig): void {
    this.config = cfg
    const paint = PAINTS.find(p => p.id === cfg.paint) ?? PAINTS[0]
    const fin = FINISHES.find(f => f.id === cfg.finish) ?? FINISHES[0]
    const rim = RIMS.find(r => r.id === cfg.rim) ?? RIMS[0]
    this.paint.uPaint.value.set(paint.color)
    this.paint.uPaintRough.value = fin.roughness
    this.paint.uPaintMetal.value = fin.metalness
    this.rim.uRim.value.set(rim.color)
    this.rim.uRimMetal.value = rim.id === 'black' ? 0.2 : 0.75
    // Suspension lift raises the body visually.
    this.bodyGroup.position.y = cfg.upgrades.suspension * 0.035
    this.buildAccessories(cfg)
  }

  private buildAccessories(cfg: VehicleConfig): void {
    for (const c of [...this.accessories.children]) {
      this.accessories.remove(c)
      c.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose() } })
    }
    this.barGlow = []
    const g = this.geom
    const black = new THREE.MeshStandardMaterial({ color: 0x18191b, roughness: 0.6, metalness: 0.3 })
    const roofY = g.maxY + 0.02 + this.bodyGroup.position.y
    const roofFront = Math.min(g.roofZ1, g.frontZ - 0.4)
    const add = (m: THREE.Object3D) => { m.traverse(o => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).castShadow = true }); this.accessories.add(m) }
    if (cfg.accessories.includes('lightbar')) {
      const bar = new THREE.Group()
      const housing = new THREE.Mesh(new THREE.BoxGeometry(g.halfW * 1.5, 0.09, 0.1), black)
      bar.add(housing)
      const lens = new THREE.Mesh(new THREE.BoxGeometry(g.halfW * 1.42, 0.06, 0.01), new THREE.MeshStandardMaterial({ color: 0xeeeeee, emissive: 0xfff2dd, emissiveIntensity: 0.2, roughness: 0.2 }))
      lens.position.z = 0.051
      bar.add(lens)
      for (let i = -2; i <= 2; i++) {
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xfff2d8, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0 }))
        sp.position.set(i * g.halfW * 0.28, 0, 0.08)
        sp.scale.setScalar(0.45)
        bar.add(sp)
        this.barGlow.push(sp)
      }
      bar.position.set(0, roofY + 0.06, roofFront - 0.05)
      add(bar)
    }
    if (cfg.accessories.includes('cargo')) {
      const crateMat = new THREE.MeshStandardMaterial({ color: 0x3a3f35, roughness: 0.8 })
      const boxMat = new THREE.MeshStandardMaterial({ color: 0x8a6a3a, roughness: 0.85 })
      const boardMat = new THREE.MeshStandardMaterial({ color: 0xd07a1e, roughness: 0.7 })
      const z0 = Math.max(g.roofZ0, g.rearZ + 0.3), z1 = roofFront - 0.35
      const span = Math.max(0.6, z1 - z0)
      const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.32, span * 0.42), crateMat)
      c1.position.set(g.halfW * 0.42, roofY + 0.18, z0 + span * 0.25)
      const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.28, span * 0.36), boxMat)
      c2.position.set(-g.halfW * 0.42, roofY + 0.16, z0 + span * 0.3)
      const b1 = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.05, span * 0.7), boardMat)
      b1.position.set(0, roofY + 0.36, z0 + span * 0.45)
      const spare = new THREE.Mesh(new THREE.TorusGeometry(g.wheelR * 0.7, g.wheelR * 0.28, 8, 20).rotateX(Math.PI / 2), black)
      spare.position.set(0, roofY + 0.1, z0 + span * 0.82)
      add(c1); add(c2); add(b1); add(spare)
    }
    if (cfg.accessories.includes('jerrycans')) {
      const canMat = new THREE.MeshStandardMaterial({ color: 0x4f5a3a, roughness: 0.55, metalness: 0.2 })
      for (const sx of [1, -1]) {
        const can = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.46, 0.34), canMat)
        can.position.set(sx * (g.halfW + 0.06), g.wheelY + g.wheelR * 1.6, g.rearZ + 0.45)
        add(can)
      }
    }
    if (cfg.accessories.includes('snorkel')) {
      const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, g.maxY - g.hoodY + 0.15, 12), black)
      pipe.position.set(-g.halfW - 0.04, (g.maxY + g.hoodY) / 2 + 0.05, g.seat.z + 0.62)
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.12, 0.2), black)
      cap.position.set(-g.halfW - 0.04, g.maxY + 0.12, g.seat.z + 0.66)
      add(pipe); add(cap)
    }
  }

  setLights(on: boolean, brake: number, reverse: boolean): void {
    for (const s of this.headlights) s.intensity = on ? 160 : 0
    for (const gl of this.glows) gl.material.opacity = on ? 0.95 : 0
    for (const t of this.tails) t.material.opacity = (on ? 0.45 : 0) + brake * 0.55 + (reverse ? 0.2 : 0)
    const bar = on && this.config?.accessories.includes('lightbar')
    for (const b of this.barGlow) b.material.opacity = bar ? 0.9 : 0
  }

  setDirt(amount: number, biome: BiomeId, mud: string): void {
    this.paint.uDirt.value = amount
    this.paint.uDirtColor.value.set(biome === 'himalaya' ? '#5b4f43' : mud)
  }

  /** Interior view: clip the shell above the beltline and show the procedural cockpit. */
  setCockpit(on: boolean): void {
    this.cockpit.visible = on
    this.paint.uClipY.value = on ? this.geom.hoodY + 0.05 : 1e5
    this.accessories.visible = !on
  }

  setDoor(open: number): void {
    if (this.door) this.door.pivot.rotation.y = -open * 1.15
  }

  updateVisual(wheels: { steer: number; spin: number; comp: number }[], steerInput: number, speedKmh: number, rpm: number, gear: string): void {
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i], s = wheels[i]
      w.steer.position.y = w.y + s.comp
      w.steer.rotation.y = s.steer
      w.spin.rotation.x = s.spin
    }
    this.steeringWheel.rotation.z = -steerInput * 2.2
    if (this.cockpit.visible) {
      const label = `${Math.round(speedKmh)}|${Math.round(rpm / 100)}|${gear}`
      if (label !== this.gauge.last) {
        this.gauge.last = label
        const c = this.gauge.canvas.getContext('2d')!
        c.fillStyle = '#0c0d0f'; c.fillRect(0, 0, 512, 192)
        const dial = (cx: number, v: number, max: number, text: string, sub: string) => {
          c.strokeStyle = '#3a3d42'; c.lineWidth = 10
          c.beginPath(); c.arc(cx, 100, 72, Math.PI * 0.75, Math.PI * 2.25); c.stroke()
          c.strokeStyle = '#f2a33a'
          c.beginPath(); c.arc(cx, 100, 72, Math.PI * 0.75, Math.PI * (0.75 + 1.5 * clamp(v / max, 0, 1))); c.stroke()
          c.fillStyle = '#f4efe6'; c.font = 'bold 40px sans-serif'; c.textAlign = 'center'
          c.fillText(text, cx, 112)
          c.fillStyle = '#8a8d92'; c.font = '20px sans-serif'; c.fillText(sub, cx, 150)
        }
        dial(120, speedKmh, 180, String(Math.round(speedKmh)), 'km/h')
        dial(392, rpm, 6000, gear, 'x1000 rpm')
        this.gauge.tex.needsUpdate = true
      }
    }
  }

  dispose(): void {
    this.root.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose() })
    this.gauge.tex.dispose()
    this.root.removeFromParent()
  }
}

export type DriveInput = { throttle: number; brake: number; steer: number; handbrake: boolean }

/** Raycast-suspension rigid body with a saturating tyre model. Simulated in 1/120 s substeps. */
export class VehiclePhysics {
  readonly pos = new THREE.Vector3()
  readonly quat = new THREE.Quaternion()
  readonly vel = new THREE.Vector3()
  readonly ang = new THREE.Vector3()
  readonly prevPos = new THREE.Vector3()
  readonly prevQuat = new THREE.Quaternion()
  readonly wheels = [0, 1, 2, 3].map(() => ({ comp: 0, prevX: 0, steer: 0, spin: 0, spinRate: 0, grounded: false, surface: 'dirt' as Surface, slip: 0 }))
  readonly input: DriveInput = { throttle: 0, brake: 0, steer: 0, handbrake: true }
  lowRange = false
  steer = 0
  rpm = 850
  gear = 1
  reverse = false
  speed = 0
  /** World-space centre of mass offset (local). */
  private com: THREE.Vector3
  private inertia: THREE.Vector3
  private mass: number
  upsideTime = 0
  waterDepth = 0
  flooded = false
  impact = 0
  dirt = 0
  awake = true
  private sleepTimer = 0
  grounded = 0
  private tmp = { v: new THREE.Vector3(), w: new THREE.Vector3(), r: new THREE.Vector3(), f: new THREE.Vector3(), s: new THREE.Vector3(), n: new THREE.Vector3(), u: new THREE.Vector3(), q: new THREE.Quaternion(), p: new THREE.Vector3() }
  private nrm = { x: 0, y: 1, z: 0 }

  constructor(readonly def: VehicleDef, readonly geom: VehicleGeom, public config: VehicleConfig) {
    this.mass = def.mass
    this.com = new THREE.Vector3(0, geom.wheelY + geom.wheelR * 0.9, 0)
    const W = geom.halfW * 2, H = geom.maxY - geom.minY, Lz = geom.L
    const k = this.mass / 12 * 1.3
    this.inertia = new THREE.Vector3(k * (H * H + Lz * Lz), k * (W * W + Lz * Lz), k * (W * W + H * H))
  }

  get travel(): number { return this.def.travel * (1 + this.config.upgrades.suspension * 0.12) }
  get forward(): THREE.Vector3 { return new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat) }
  get up(): THREE.Vector3 { return new THREE.Vector3(0, 1, 0).applyQuaternion(this.quat) }
  get wadingLimit(): number { return this.def.wading + (this.config.accessories.includes('snorkel') ? 0.5 : 0) }
  get topSpeed(): number { return this.lowRange ? 12 : this.def.topSpeed * (1 + this.config.upgrades.engine * 0.06) }

  /** Place the vehicle (body origin) resting on the ground at x,z facing yaw. */
  place(t: TerrainData, x: number, z: number, yaw: number): void {
    this.quat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
    const h = Math.max(t.height(x, z), t.height(x + Math.sin(yaw) * 1.5, z + Math.cos(yaw) * 1.5), t.height(x - Math.sin(yaw) * 1.5, z - Math.cos(yaw) * 1.5))
    // Origin height so wheels touch the ground with half travel compressed.
    const y = h + this.geom.wheelR - this.geom.wheelY + this.travel * 0.1
    this.pos.set(x, y, z).add(this.com.clone().applyQuaternion(this.quat))
    this.vel.set(0, 0, 0)
    this.ang.set(0, 0, 0)
    this.prevPos.copy(this.pos)
    this.prevQuat.copy(this.quat)
    this.awake = true
    this.sleepTimer = 0
  }

  /** Body origin (model frame origin) in world space. */
  originAt(alpha: number, outP: THREE.Vector3, outQ: THREE.Quaternion): void {
    outQ.slerpQuaternions(this.prevQuat, this.quat, alpha)
    outP.lerpVectors(this.prevPos, this.pos, alpha).sub(this.com.clone().applyQuaternion(outQ))
  }

  private applyImpulse(point: THREE.Vector3, j: THREE.Vector3): void {
    this.vel.addScaledVector(j, 1 / this.mass)
    const r = this.tmp.r.copy(point).sub(this.pos)
    const torque = r.cross(j)
    this.addAngular(torque, 1)
  }

  private addAngular(torque: THREE.Vector3, dt: number): void {
    const qi = this.tmp.q.copy(this.quat).invert()
    const tb = torque.clone().applyQuaternion(qi)
    const wb = this.ang.clone().applyQuaternion(qi)
    wb.x += (tb.x / this.inertia.x) * dt
    wb.y += (tb.y / this.inertia.y) * dt
    wb.z += (tb.z / this.inertia.z) * dt
    this.ang.copy(wb.applyQuaternion(this.quat))
  }

  step(dt: number, t: TerrainData, col: ColliderHash, wet: number, others: VehiclePhysics[]): void {
    this.prevPos.copy(this.pos)
    this.prevQuat.copy(this.quat)
    if (!this.awake) return
    const sub = 2
    for (let i = 0; i < sub; i++) this.substep(dt / sub, t, col, wet)
    this.collideVehicles(others)
    // Sleep when parked and settled so idle vehicles cost nothing.
    if (this.input.handbrake && this.input.throttle === 0 && this.vel.lengthSq() < 0.01 && this.ang.lengthSq() < 0.005) {
      this.sleepTimer += dt
      if (this.sleepTimer > 1.5) { this.awake = false; this.vel.set(0, 0, 0); this.ang.set(0, 0, 0) }
    } else this.sleepTimer = 0
  }

  wake(): void { this.awake = true; this.sleepTimer = 0 }

  private substep(dt: number, t: TerrainData, col: ColliderHash, wet: number): void {
    const g = this.geom, m = this.mass, tmp = this.tmp
    const up = tmp.u.set(0, 1, 0).applyQuaternion(this.quat)
    const fwdBody = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat)
    const force = new THREE.Vector3(0, -9.81 * m, 0)
    const torque = new THREE.Vector3()
    const addForceAt = (f: THREE.Vector3, p: THREE.Vector3) => {
      force.add(f)
      torque.add(tmp.r.copy(p).sub(this.pos).cross(f))
    }
    this.speed = this.vel.dot(fwdBody)
    const inp = this.input
    // Steering, reduced at speed for stability.
    const maxSteer = 0.62 / (1 + Math.abs(this.speed) / 15)
    this.steer = lerp(this.steer, inp.steer * maxSteer, 1 - Math.exp(-dt * 7))
    // Engine.
    const P = m * 92 * this.def.power * (1 + this.config.upgrades.engine * 0.16)
    const tractionMax = m * 9.81 * 0.85 * (this.lowRange ? 1.35 : 1)
    const top = this.topSpeed
    const flooded = this.waterDepth > this.wadingLimit
    this.flooded = flooded
    let drive = 0
    if (inp.throttle > 0) {
      const v = Math.abs(this.speed)
      const gov = 1 - smoothstep(top * 0.88, top, v)
      drive = Math.min(tractionMax, P / Math.max(v, 3.5)) * inp.throttle * gov * (this.reverse ? -0.6 : 1) * (flooded ? 0.15 : 1)
      if (this.reverse && v > 9) drive = 0
    }
    const tyre = 1 + this.config.upgrades.tires * 0.08
    const kSpring = (m * 9.81) / (4 * this.travel * 0.55)
    const cDamp = 2 * 0.42 * Math.sqrt(kSpring * m / 4)
    let groundedCount = 0
    const contacts: { p: THREE.Vector3; n: THREE.Vector3; N: number; f: THREE.Vector3; s: THREE.Vector3; mu: number; i: number; drag: number }[] = []
    for (let i = 0; i < 4; i++) {
      const w = this.geom === g ? null : null
      void w
      const lw = { x: i % 2 === 0 ? g.track : -g.track, z: i < 2 ? g.axleF : g.axleR }
      const mountLocal = tmp.p.set(lw.x, g.wheelY + this.travel * 0.5, lw.z).sub(this.com)
      const M = mountLocal.applyQuaternion(this.quat).add(this.pos)
      const gh = t.height(M.x, M.z)
      const uy = Math.max(up.y, 0.25)
      const sC = (M.y - (gh + g.wheelR)) / uy
      const ws = this.wheels[i]
      const travel = this.travel
      let ext = clamp(sC, 0, travel)
      const x = travel - ext
      if (sC >= travel || up.y < 0.2) {
        ws.grounded = false
        ws.comp = lerp(ws.comp, -this.travel * 0.5 + 0.0, 0.2)
        ws.prevX = x
        ws.spinRate *= 0.995
        continue
      }
      const xd = (x - ws.prevX) / dt
      ws.prevX = x
      let N = kSpring * x + cDamp * xd
      if (sC < 0) N += kSpring * 6 * -sC + cDamp * 2 * Math.max(0, xd)
      N = Math.max(0, N)
      ws.grounded = true
      groundedCount++
      ws.comp = this.travel * 0.5 - ext
      const C = M.clone().addScaledVector(up, -ext)
      const P0 = C.clone(); P0.y -= g.wheelR
      t.normal(P0.x, P0.z, this.nrm)
      const n = new THREE.Vector3(this.nrm.x, this.nrm.y, this.nrm.z)
      addForceAt(up.clone().multiplyScalar(N), P0)
      const steer = i < 2 ? this.steer : 0
      ws.steer = steer
      const f = new THREE.Vector3(Math.sin(steer), 0, Math.cos(steer)).applyQuaternion(this.quat)
      f.addScaledVector(n, -f.dot(n)).normalize()
      const s = new THREE.Vector3().crossVectors(n, f).normalize()
      const surf = t.surface(P0.x, P0.z)
      ws.surface = surf
      const mu = SURF_MU[surf] * this.def.grip * tyre * (1 - wet * (surf === 'road' || surf === 'rock' ? 0.12 : 0.2))
      contacts.push({ p: P0, n, N, f, s, mu, i, drag: SURF_DRAG[surf] / tyre })
    }
    this.grounded = groundedCount
    // Tyre forces.
    const mw = m / 4
    for (const c of contacts) {
      const r = tmp.r.copy(c.p).sub(this.pos)
      const vc = tmp.v.copy(this.vel).add(tmp.w.copy(this.ang).cross(r))
      const vL = vc.dot(c.f), vS = vc.dot(c.s)
      let FL = 0, FS = 0
      const maxF = c.mu * c.N
      const rear = c.i >= 2
      // Drive split evenly over grounded wheels (locked 4x4).
      if (drive !== 0) FL += drive / Math.max(1, contacts.length)
      const braking = inp.brake > 0 && !this.reverse ? inp.brake : 0
      const cancel = (v: number, k: number) => -v * (mw / dt) * k
      if (braking > 0) FL += clamp(cancel(vL, 0.5), -maxF * braking, maxF * braking)
      if (inp.handbrake && (rear || Math.abs(this.speed) < 2 || inp.throttle === 0 && Math.abs(this.speed) < 0.5)) FL += clamp(cancel(vL, 0.5), -maxF * 0.9, maxF * 0.9)
      // Rolling / surface resistance.
      FL += -vL * c.drag * mw * 2.2 - Math.sign(vL) * Math.min(Math.abs(vL) * mw * 4, mw * 9.81 * c.drag * 0.6)
      // Engine braking off-throttle.
      if (inp.throttle === 0 && braking === 0) FL += clamp(cancel(vL, 0.02), -mw * 1.2, mw * 1.2)
      const latGrip = inp.handbrake && rear && Math.abs(this.speed) > 3 ? 0.42 : 1
      FS = clamp(cancel(vS, 0.5), -maxF * latGrip, maxF * latGrip)
      const tot = Math.hypot(FL, FS)
      if (tot > maxF && tot > 0) { const k = maxF / tot; FL *= k; FS *= k }
      this.wheels[c.i].slip = clamp(Math.abs(vS) / 6 + (tot >= maxF * 0.98 ? 0.4 : 0), 0, 1)
      const F = c.f.clone().multiplyScalar(FL).addScaledVector(c.s, FS)
      addForceAt(F, c.p)
      this.wheels[c.i].spinRate = vL / g.wheelR + (drive !== 0 && tot >= maxF * 0.98 ? Math.sign(drive) * 6 : 0)
    }
    for (let i = 0; i < 4; i++) this.wheels[i].spin += this.wheels[i].spinRate * dt
    // Aerodynamic drag.
    const v2 = this.vel.length()
    force.addScaledVector(this.vel, -0.5 * 1.2 * 1.9 * v2)
    // Water drag.
    const ox = this.pos.x, oz = this.pos.z
    this.waterDepth = Math.max(0, t.waterAt(ox, oz) - t.height(ox, oz))
    if (this.waterDepth > 0.05) {
      force.addScaledVector(this.vel, -m * 0.6 * Math.min(1.2, this.waterDepth))
      force.y += m * 9.81 * 0.25 * clamp(this.waterDepth - 0.6, 0, 1)
    }
    // Mud accumulates on the body; rain and water wash it.
    const surfDirty = contacts.some(c => this.wheels[c.i].surface === 'mud') ? 1 : contacts.some(c => this.wheels[c.i].surface === 'sand' || this.wheels[c.i].surface === 'dirt') ? 0.25 : 0
    this.dirt = clamp(this.dirt + dt * Math.abs(this.speed) * 0.0015 * surfDirty - dt * (wet * 0.004 + (this.waterDepth > 0.3 ? 0.05 : 0)), 0, 1)
    // Integrate linear.
    this.vel.addScaledVector(force, dt / m)
    // Angular with gentle damping; extra yaw damping when grounded.
    this.addAngular(torque, dt)
    this.ang.multiplyScalar(1 - dt * (groundedCount ? 0.6 : 0.1))
    this.pos.addScaledVector(this.vel, dt)
    const wl = this.ang.length()
    if (wl > 1e-6) {
      const dq = tmp.q.setFromAxisAngle(tmp.n.copy(this.ang).divideScalar(wl), wl * dt)
      this.quat.premultiply(dq).normalize()
    }
    this.bodyContacts(t, dt)
    this.collideStatic(col)
    // World bounds.
    const lim = 790
    for (const ax of ['x', 'z'] as const) {
      if (Math.abs(this.pos[ax]) > lim) { this.pos[ax] = Math.sign(this.pos[ax]) * lim; this.vel[ax] *= -0.2 }
    }
    // Reverse logic: switch to reverse when stopped and holding brake.
    if (!this.reverse && inp.brake > 0 && this.speed < 0.8 && inp.throttle === 0) this.reverseHold += dt
    else this.reverseHold = 0
    if (this.reverseHold > 0.25) this.reverse = true
    if (this.reverse && inp.throttle === 0 && inp.brake === 0 && this.speed > -0.5) this.reverse = false
    this.upsideTime = up.y < 0.35 ? this.upsideTime + dt : 0
    this.updateEngine(dt)
  }
  private reverseHold = 0

  private bodyContacts(t: TerrainData, dt: number): void {
    const g = this.geom
    const pts = [
      [g.halfW * 0.9, g.minY + g.wheelR * 0.9, g.frontZ * 0.92], [-g.halfW * 0.9, g.minY + g.wheelR * 0.9, g.frontZ * 0.92],
      [g.halfW * 0.9, g.minY + g.wheelR * 0.9, g.rearZ * 0.92], [-g.halfW * 0.9, g.minY + g.wheelR * 0.9, g.rearZ * 0.92],
      [g.halfW * 0.85, g.maxY, g.frontZ * 0.5], [-g.halfW * 0.85, g.maxY, g.frontZ * 0.5],
      [g.halfW * 0.85, g.maxY, g.rearZ * 0.7], [-g.halfW * 0.85, g.maxY, g.rearZ * 0.7],
      [0, g.minY + g.wheelR, 0],
    ]
    const p = new THREE.Vector3(), r = new THREE.Vector3(), v = new THREE.Vector3()
    this.impact = Math.max(0, this.impact - dt * 2)
    for (const lp of pts) {
      p.set(lp[0], lp[1], lp[2]).sub(this.com).applyQuaternion(this.quat).add(this.pos)
      const h = t.height(p.x, p.z)
      const d = h - p.y
      if (d <= 0) continue
      this.pos.y += d * 0.6
      r.copy(p).sub(this.pos)
      v.copy(this.vel).add(new THREE.Vector3().copy(this.ang).cross(r))
      if (v.y < 0) {
        const j = new THREE.Vector3(-v.x * 0.15, -v.y * 1.2, -v.z * 0.15).multiplyScalar(this.mass / 6)
        this.applyImpulse(p, j)
        this.impact = Math.max(this.impact, Math.min(1, -v.y / 6))
      }
    }
  }

  private collideStatic(col: ColliderHash): void {
    const g = this.geom
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat)
    fwd.y = 0
    fwd.normalize()
    const r = g.halfW * 0.95
    const span = (g.frontZ - g.rearZ) / 2 - r * 0.8
    const mid = (g.frontZ + g.rearZ) / 2
    for (const k of [-1, -0.33, 0.33, 1]) {
      const cx = this.pos.x + fwd.x * (mid + k * span), cz = this.pos.z + fwd.z * (mid + k * span)
      col.query(cx, cz, r + 6, c => {
        if (c.kind === 'vehicle') return
        const dx = cx - c.x, dz = cz - c.z, d = Math.hypot(dx, dz), min = r + c.r
        if (d >= min || d < 1e-4) return
        const nx = dx / d, nz = dz / d, pen = min - d
        this.pos.x += nx * pen
        this.pos.z += nz * pen
        const pt = new THREE.Vector3(cx - nx * r, this.pos.y, cz - nz * r)
        const rr = pt.clone().sub(this.pos)
        const vp = this.vel.clone().add(this.ang.clone().cross(rr))
        const vn = vp.x * nx + vp.z * nz
        if (vn < 0) {
          const j = new THREE.Vector3(nx, 0, nz).multiplyScalar(-vn * 1.25 * this.mass * 0.55)
          this.applyImpulse(pt, j)
          this.impact = Math.max(this.impact, Math.min(1, -vn / 8))
        }
      })
    }
  }

  private collideVehicles(others: VehiclePhysics[]): void {
    for (const o of others) {
      if (o === this) continue
      const dx = this.pos.x - o.pos.x, dz = this.pos.z - o.pos.z
      const d = Math.hypot(dx, dz), min = (this.geom.L + o.geom.L) * 0.36
      if (d < min && d > 1e-3) {
        const nx = dx / d, nz = dz / d, pen = (min - d) * 0.5
        this.pos.x += nx * pen; this.pos.z += nz * pen
        o.pos.x -= nx * pen; o.pos.z -= nz * pen
        const rv = (this.vel.x - o.vel.x) * nx + (this.vel.z - o.vel.z) * nz
        if (rv < 0) {
          const j = -rv * 0.6
          this.vel.x += nx * j * 0.5; this.vel.z += nz * j * 0.5
          o.vel.x -= nx * j * 0.5; o.vel.z -= nz * j * 0.5
          o.wake()
        }
      }
    }
  }

  private updateEngine(dt: number): void {
    const v = Math.abs(this.speed)
    const bands = this.lowRange ? [0, 12] : [0, 7, 14, 22, 31, 60]
    if (this.reverse || this.lowRange) this.gear = 1
    else {
      while (this.gear < bands.length - 1 && v > bands[this.gear] * 0.98) this.gear++
      while (this.gear > 1 && v < bands[this.gear - 1] * 0.8) this.gear--
    }
    const lo = bands[this.gear - 1], hi = bands[this.gear]
    const frac = clamp((v - lo * 0.7) / Math.max(1, hi - lo * 0.7), 0, 1)
    const slip = this.wheels.reduce((a, w) => a + w.slip, 0) / 4
    const target = 850 + frac * 4200 + this.input.throttle * 500 + slip * 900 * this.input.throttle
    this.rpm = lerp(this.rpm, Math.min(5600, target), 1 - Math.exp(-dt * 8))
  }

  get gearLabel(): string { return this.reverse ? 'R' : this.lowRange ? 'L' : String(this.gear) }

  recover(t: TerrainData): void {
    const fwd = this.forward
    const yaw = Math.atan2(fwd.x, fwd.z)
    this.place(t, this.pos.x, this.pos.z, yaw)
    this.pos.y += 0.6
  }

  /** Footprint circles (world) used by on-foot collision and animals. */
  footprint(out: { x: number; z: number; r: number }[]): void {
    const g = this.geom
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat)
    fwd.y = 0; fwd.normalize()
    const r = g.halfW * 0.98
    const span = (g.frontZ - g.rearZ) / 2 - r * 0.8
    const mid = (g.frontZ + g.rearZ) / 2
    out.length = 0
    for (const k of [-1, -0.33, 0.33, 1]) out.push({ x: this.pos.x + fwd.x * (mid + k * span), z: this.pos.z + fwd.z * (mid + k * span), r })
  }
}
