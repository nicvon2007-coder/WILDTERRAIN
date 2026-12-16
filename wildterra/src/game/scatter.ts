import * as THREE from 'three'
import type { PropKind } from './data'
import { clamp, mulberry32, smoothstep } from './noise'
import { CELL, HALF, RES, type TerrainData } from './terrain'
import { FOG_GLSL, WORLD_UNIFORMS } from './sky'

export type Collider = { x: number; z: number; r: number; kind: 'tree' | 'rock' | 'camp' | 'vehicle' }

/** Uniform-grid spatial hash for static circle colliders. */
export class ColliderHash {
  private cells = new Map<number, Collider[]>()
  private readonly size = 16
  readonly all: Collider[] = []
  private key(i: number, j: number): number { return (i + 512) * 4096 + (j + 512) }
  add(c: Collider): void {
    this.all.push(c)
    const i0 = Math.floor((c.x - c.r) / this.size), i1 = Math.floor((c.x + c.r) / this.size)
    const j0 = Math.floor((c.z - c.r) / this.size), j1 = Math.floor((c.z + c.r) / this.size)
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = this.key(i, j)
      let list = this.cells.get(k)
      if (!list) this.cells.set(k, (list = []))
      list.push(c)
    }
  }
  query(x: number, z: number, r: number, fn: (c: Collider) => void): void {
    const i0 = Math.floor((x - r) / this.size), i1 = Math.floor((x + r) / this.size)
    const j0 = Math.floor((z - r) / this.size), j1 = Math.floor((z + r) / this.size)
    const seen = new Set<Collider>()
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const list = this.cells.get(this.key(i, j))
      if (!list) continue
      for (const c of list) if (!seen.has(c)) { seen.add(c); fn(c) }
    }
  }
  /** Push a circle out of all colliders; returns the accumulated push (x, z) or null. */
  resolve(x: number, z: number, r: number, out: { x: number; z: number }): boolean {
    let hit = false
    out.x = x; out.z = z
    this.query(x, z, r + 8, c => {
      const dx = out.x - c.x, dz = out.z - c.z, d = Math.hypot(dx, dz), min = r + c.r
      if (d < min && d > 1e-4) {
        out.x = c.x + (dx / d) * min
        out.z = c.z + (dz / d) * min
        hit = true
      }
    })
    return hit
  }
}

export type PropModel = { geometry: THREE.BufferGeometry; material: THREE.Material; size: THREE.Vector3; minY: number }

/** Extract the single textured mesh from a prop GLB with its node transform baked in. */
export function propFromGltf(root: THREE.Object3D): PropModel {
  root.updateMatrixWorld(true)
  let mesh: THREE.Mesh | undefined
  root.traverse(o => { if (!mesh && (o as THREE.Mesh).isMesh) mesh = o as THREE.Mesh })
  const geometry = mesh!.geometry.clone().applyMatrix4(mesh!.matrixWorld)
  geometry.computeBoundingBox()
  const bb = geometry.boundingBox!
  const size = bb.getSize(new THREE.Vector3())
  const src = mesh!.material as THREE.MeshStandardMaterial
  const material = src.clone()
  material.roughness = 0.92
  material.metalness = 0
  material.side = THREE.DoubleSide
  return { geometry, material, size, minY: bb.min.y }
}

type Inst = { x: number; y: number; z: number; s: number; rot: number; tint: number }

const PROP_RULES: Record<PropKind, { trunk: number; slopeMin: number; cluster: number; spacing: number }> = {
  pine: { trunk: 0.05, slopeMin: 0.72, cluster: 0.35, spacing: 5 },
  acacia: { trunk: 0.035, slopeMin: 0.85, cluster: -0.1, spacing: 18 },
  jungletree: { trunk: 0.05, slopeMin: 0.68, cluster: 0.6, spacing: 6 },
  rock: { trunk: 0.4, slopeMin: 0.4, cluster: 0, spacing: 4 },
}

/**
 * Trees and rocks: near instances render the full GLB mesh; everything else renders as a
 * cylindrical billboard impostor captured from the model at boot. One draw call per kind and LOD.
 */
export class Scatter {
  readonly group = new THREE.Group()
  readonly colliders = new ColliderHash()
  private kinds: { kind: PropKind; inst: Inst[]; near: THREE.InstancedMesh; far: THREE.InstancedMesh; nearR: number }[] = []
  private last = new THREE.Vector3(1e9, 0, 1e9)
  private disposables: { dispose(): void }[] = []
  readonly campMeshes: THREE.Mesh[] = []
  readonly campLights: THREE.PointLight[] = []

  constructor(readonly data: TerrainData, models: Partial<Record<PropKind | 'camp', PropModel>>, renderer: THREE.WebGLRenderer, quality: 'low' | 'medium' | 'high') {
    const rnd = mulberry32(data.biome.seed * 13 + 5)
    const amount = quality === 'low' ? 0.6 : quality === 'medium' ? 0.85 : 1
    const shadows = quality !== 'low'
    const avoid = [...data.camps.map(c => ({ x: c.x, z: c.z, r: c.id === 'base' ? 55 : 32 })), ...data.checkpoints.map(c => ({ x: c.x, z: c.z, r: 14 }))]
    if (data.waterfall) avoid.push({ x: data.waterfall.x, z: data.waterfall.z, r: 20 })
    const nrm = { x: 0, y: 0, z: 0 }
    for (const def of data.biome.props) {
      const model = models[def.kind]
      if (!model) continue
      const rule = PROP_RULES[def.kind]
      const inst: Inst[] = []
      const want = Math.round(def.count * amount)
      let tries = 0
      while (inst.length < want && tries++ < want * 30) {
        const x = (rnd() - 0.5) * (2 * HALF - 30), z = (rnd() - 0.5) * (2 * HALF - 30)
        // Forest clustering: density mask from low-frequency noise.
        const mask = data.noise.fbm(x / 260 + 17, z / 260 - 4, 3)
        if (rule.cluster > 0 && mask < rule.cluster - 0.6 + rnd() * 0.5) continue
        if (data.roadWeight(x, z) > 0.01) continue
        const y = data.height(x, z)
        const w = data.waterAt(x, z)
        if (y < w + 0.4) continue
        data.normal(x, z, nrm)
        if (nrm.y < rule.slopeMin) continue
        if (def.kind !== 'rock' && y > data.snowLine + 12) continue
        if (def.kind === 'rock' && nrm.y > 0.95 && rnd() < 0.5) continue
        let blocked = false
        for (const a of avoid) if ((a.x - x) ** 2 + (a.z - z) ** 2 < a.r * a.r) { blocked = true; break }
        if (blocked) continue
        // Keep trees off the road shoulders.
        const k = data.nearestRoute(x, z)
        const rp = data.route[k]
        if ((rp.x - x) ** 2 + (rp.z - z) ** 2 < (def.kind === 'rock' ? 9 : 11) ** 2) continue
        const s = def.minScale + (def.maxScale - def.minScale) * Math.pow(rnd(), 1.6)
        const yy = y - model.minY * s - (def.kind === 'rock' ? s * 0.18 : s * 0.01)
        inst.push({ x, y: yy, z, s, rot: rnd() * Math.PI * 2, tint: rnd() })
        const r = rule.trunk * s
        if (def.kind !== 'rock' || s > 1.4) this.colliders.add({ x, z, r: Math.max(0.35, r), kind: def.kind === 'rock' ? 'rock' : 'tree' })
      }
      // ---- near (full mesh) LOD
      const nearR = def.kind === 'rock' ? 140 : 170
      const cap = Math.min(inst.length, quality === 'high' ? 650 : 420)
      const near = new THREE.InstancedMesh(model.geometry, model.material, Math.max(1, cap))
      near.count = 0
      near.castShadow = shadows
      near.receiveShadow = true
      near.frustumCulled = false
      // ---- impostor LOD
      const imp = this.makeImpostor(model, renderer, def.kind)
      const far = new THREE.InstancedMesh(imp.geometry, imp.material, Math.max(1, inst.length))
      far.frustumCulled = false
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3()
      inst.forEach((it, i) => {
        p.set(it.x, it.y + model.minY * it.s, it.z)
        sc.setScalar(it.s)
        m.compose(p, q.identity(), sc)
        far.setMatrixAt(i, m)
      })
      far.instanceMatrix.needsUpdate = true
      this.group.add(near, far)
      this.kinds.push({ kind: def.kind, inst, near, far, nearR })
      this.disposables.push(imp.geometry, imp.material, imp.texture)
    }
    // ---- camps
    const camp = models.camp
    if (camp) {
      for (const c of data.camps) {
        const s = c.id === 'base' ? 11 : 9
        const mesh = new THREE.Mesh(camp.geometry, camp.material)
        mesh.scale.setScalar(s)
        // Tent sits beside the road; the fire pit faces it.
        const ox = c.x + Math.sin(c.yaw + Math.PI / 2) * 14, oz = c.z + Math.cos(c.yaw + Math.PI / 2) * 14
        mesh.position.set(ox, data.height(ox, oz) - camp.minY * s - 0.05, oz)
        mesh.rotation.y = c.yaw
        mesh.castShadow = shadows
        mesh.receiveShadow = true
        this.group.add(mesh)
        this.campMeshes.push(mesh)
        this.colliders.add({ x: ox, z: oz, r: s * 0.3, kind: 'camp' })
        const light = new THREE.PointLight(0xff9a4a, 0, 26, 1.6)
        light.position.set(ox, mesh.position.y + 1.2, oz)
        this.group.add(light)
        this.campLights.push(light)
      }
    }
  }

  private makeImpostor(model: PropModel, renderer: THREE.WebGLRenderer, kind: PropKind) {
    const S = 256
    const rt = new THREE.WebGLRenderTarget(S, S, { colorSpace: THREE.SRGBColorSpace })
    const scene = new THREE.Scene()
    const mesh = new THREE.Mesh(model.geometry, model.material)
    scene.add(mesh, new THREE.AmbientLight(0xffffff, 2.2), new THREE.DirectionalLight(0xffffff, 1.2))
    const w = Math.max(model.size.x, model.size.z), h = model.size.y
    const half = Math.max(w, h) / 2
    const cam = new THREE.OrthographicCamera(-half, half, half, -half, -10, 10)
    const cy = model.minY + h / 2
    cam.position.set(0, cy, 3)
    cam.lookAt(0, cy, 0)
    const prevTarget = renderer.getRenderTarget(), prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha()
    const prevTone = renderer.toneMapping
    renderer.toneMapping = THREE.NoToneMapping
    renderer.setRenderTarget(rt)
    renderer.setClearColor(0x000000, 0)
    renderer.clear()
    renderer.render(scene, cam)
    renderer.setRenderTarget(prevTarget)
    renderer.setClearColor(prevClear, prevAlpha)
    renderer.toneMapping = prevTone
    const texture = rt.texture
    const geometry = new THREE.PlaneGeometry(half * 2, half * 2)
    geometry.translate(0, h / 2, 0)
    const material = new THREE.ShaderMaterial({
      transparent: false, alphaToCoverage: false, side: THREE.DoubleSide,
      uniforms: { map: { value: texture }, ...WORLD_UNIFORMS, uNearR: { value: kind === 'rock' ? 140 : 170 }, uFocus: { value: new THREE.Vector3() } },
      vertexShader: `varying vec2 vUv; varying float vDist; varying float vFD; uniform float uNearR; uniform vec3 uFocus;
        void main(){
          vUv = uv;
          vec3 c = (instanceMatrix * vec4(0.0,0.0,0.0,1.0)).xyz;
          float s = length(instanceMatrix[0].xyz);
          vec3 toCam = cameraPosition - c; toCam.y = 0.0;
          vec3 right = normalize(vec3(toCam.z, 0.0, -toCam.x) + 1e-5);
          vec3 wp = c + right * position.x * s + vec3(0.0, 1.0, 0.0) * position.y * s;
          vDist = length(cameraPosition - wp);
          vFD = length(c.xz - uFocus.xz);
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: `uniform sampler2D map; varying vec2 vUv; varying float vDist; varying float vFD; uniform vec3 uSunColor, uAmbient; uniform float uNearR;
        ${FOG_GLSL}
        void main(){
          vec4 t = texture2D(map, vUv);
          // Dither in over the last metres of the near radius so LOD swaps are not visible pops.
          float fade = smoothstep(uNearR - 10.0, uNearR + 6.0, vFD);
          float d = fract(dot(gl_FragCoord.xy, vec2(0.0671, 0.00583)) * 52.98);
          if (t.a < 0.5 || d > fade) discard;
          vec3 col = t.rgb * (uAmbient * 1.25 + uSunColor * 0.55);
          gl_FragColor = vec4(applyFog(col, vDist), 1.0);
          #include <colorspace_fragment>
        }`,
    })
    return { geometry, material, texture: rt }
  }

  /** Refresh which instances use the full mesh; cheap enough to run every ~12 m of travel. */
  update(focus: THREE.Vector3, force = false): void {
    if (!force && this.last.distanceToSquared(focus) < 144) return
    this.last.copy(focus)
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0)
    for (const k of this.kinds) {
      const cap = k.near.instanceMatrix.count
      const r2 = (k.nearR + 18) ** 2
      const cand: { it: Inst; d2: number }[] = []
      for (const it of k.inst) {
        const d2 = (it.x - focus.x) ** 2 + (it.z - focus.z) ** 2
        if (d2 < r2) cand.push({ it, d2 })
      }
      let radius = k.nearR
      if (cand.length > cap) {
        cand.sort((a, b) => a.d2 - b.d2)
        cand.length = cap
        radius = Math.sqrt(cand[cap - 1].d2) - 14
      }
      ;(k.far.material as THREE.ShaderMaterial).uniforms.uNearR.value = radius
      ;(k.far.material as THREE.ShaderMaterial).uniforms.uFocus.value.copy(focus)
      let n = 0
      for (const { it } of cand) {
        q.setFromAxisAngle(up, it.rot)
        p.set(it.x, it.y, it.z)
        sc.setScalar(it.s)
        m.compose(p, q, sc)
        k.near.setMatrixAt(n++, m)
      }
      k.near.count = n
      k.near.instanceMatrix.needsUpdate = true
    }
  }

  /** Nearest tree/rock instance positions (for wildlife browse targets). */
  sampleTrees(): { x: number; z: number }[] {
    const out: { x: number; z: number }[] = []
    for (const k of this.kinds) if (k.kind !== 'rock') for (let i = 0; i < k.inst.length; i += 7) out.push({ x: k.inst[i].x, z: k.inst[i].z })
    return out
  }

  setNight(night: number): void {
    for (const l of this.campLights) l.intensity = 4 + night * 40
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
    for (const k of this.kinds) { k.near.dispose(); k.far.dispose() }
    this.group.removeFromParent()
  }
}

// --------------------------------------------------------------------------- ground cover

function groundTexture(kind: 'grass' | 'fern' | 'shrub'): THREE.CanvasTexture {
  const S = 256, c = document.createElement('canvas')
  c.width = c.height = S
  const g = c.getContext('2d')!
  const rnd = mulberry32(kind.length * 31 + 7)
  if (kind === 'grass') {
    for (let i = 0; i < 70; i++) {
      const x0 = S * (0.2 + rnd() * 0.6), h = S * (0.45 + rnd() * 0.5), lean = (rnd() - 0.5) * S * 0.45, w = 2 + rnd() * 3.5
      const shade = 150 + rnd() * 105
      const grad = g.createLinearGradient(0, S, 0, S - h)
      grad.addColorStop(0, `rgb(${shade * 0.45},${shade * 0.45},${shade * 0.45})`)
      grad.addColorStop(1, `rgb(${shade},${shade},${shade})`)
      g.fillStyle = grad
      g.beginPath()
      g.moveTo(x0 - w, S)
      g.quadraticCurveTo(x0 + lean * 0.3, S - h * 0.6, x0 + lean, S - h)
      g.quadraticCurveTo(x0 + lean * 0.3 + w * 0.3, S - h * 0.6, x0 + w, S)
      g.fill()
    }
  } else if (kind === 'fern') {
    for (let f = 0; f < 7; f++) {
      const ang = -Math.PI / 2 + (f - 3) * 0.32 + (rnd() - 0.5) * 0.2
      const len = S * (0.55 + rnd() * 0.35)
      const shade = 160 + rnd() * 90
      g.strokeStyle = `rgb(${shade * 0.6},${shade * 0.6},${shade * 0.6})`
      g.fillStyle = `rgb(${shade},${shade},${shade})`
      g.lineWidth = 2
      const bx = S / 2, by = S
      for (let k = 0; k < 18; k++) {
        const t = k / 18
        const x = bx + Math.cos(ang) * len * t + Math.sin(t * 3) * 6 * (f - 3)
        const y = by + Math.sin(ang) * len * t + t * t * len * 0.35
        const lw = (1 - t) * 22 + 4
        for (const side of [-1, 1]) {
          g.beginPath()
          g.ellipse(x + Math.cos(ang + side * 1.2) * lw * 0.5, y + Math.sin(ang + side * 1.2) * lw * 0.5, lw * 0.5, 3, ang + side * 1.2, 0, Math.PI * 2)
          g.fill()
        }
      }
    }
  } else {
    for (let i = 0; i < 260; i++) {
      const a = rnd() * Math.PI, r = rnd() * S * 0.42
      const x = S / 2 + Math.cos(a) * r * 1.1, y = S - Math.sin(a) * r * 1.2 - 10
      const shade = 110 + rnd() * 120
      g.fillStyle = `rgb(${shade},${shade},${shade})`
      g.beginPath()
      g.ellipse(x, y, 4 + rnd() * 5, 2 + rnd() * 3, rnd() * 3, 0, Math.PI * 2)
      g.fill()
    }
    g.strokeStyle = 'rgb(70,60,50)'
    g.lineWidth = 3
    for (let i = 0; i < 9; i++) { g.beginPath(); g.moveTo(S / 2, S); g.lineTo(S / 2 + (rnd() - 0.5) * S * 0.7, S - rnd() * S * 0.6); g.stroke() }
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}

/**
 * Infinite-feeling grass/fern/shrub field: a fixed set of clumps wraps around the focus point on
 * the GPU, reading height and density from a float texture of the terrain grid.
 */
export class GroundCover {
  readonly mesh: THREE.InstancedMesh
  private tex: THREE.DataTexture
  private map: THREE.CanvasTexture
  private mat: THREE.ShaderMaterial

  constructor(data: TerrainData, quality: 'low' | 'medium' | 'high') {
    const g = data.biome.ground
    const R = quality === 'high' ? 60 : quality === 'medium' ? 46 : 32
    const count = Math.round((quality === 'high' ? 16000 : quality === 'medium' ? 9000 : 4000) * Math.min(1.3, g.density))
    // Height + density texture.
    const buf = new Float32Array(RES * RES * 4)
    for (let k = 0; k < RES * RES; k++) {
      const i = k % RES, j = Math.floor(k / RES)
      const x = i * CELL - HALF, z = j * CELL - HALF
      const s = data.surface(x, z)
      let d = s === 'grass' ? 1 : s === 'dirt' ? 0.35 : s === 'mud' ? (g.kind === 'fern' ? 0.6 : 0.2) : s === 'sand' ? (g.kind === 'shrub' ? 0.5 : 0.05) : s === 'rock' ? 0.12 : 0
      if (data.road[k] > 0.05) d *= Math.max(0, 1 - data.road[k] * 2)
      if (data.waterAt(x, z) > data.h[k] - 0.15) d = 0
      if (data.h[k] > data.snowLine - 10) d *= 1 - smoothstep(data.snowLine - 10, data.snowLine + 10, data.h[k])
      buf[k * 4] = data.h[k]; buf[k * 4 + 1] = clamp(d, 0, 1)
    }
    for (const c of data.camps) {
      // Trampled ground around camps.
      const r = c.id === 'base' ? 30 : 14
      for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) {
        const x = i * CELL - HALF, z = j * CELL - HALF
        if ((x - c.x) ** 2 + (z - c.z) ** 2 < r * r) buf[(j * RES + i) * 4 + 1] *= 0.15
      }
    }
    this.tex = new THREE.DataTexture(buf, RES, RES, THREE.RGBAFormat, THREE.FloatType)
    this.tex.needsUpdate = true
    this.map = groundTexture(g.kind)
    // Three crossed cards per clump.
    const card = new THREE.PlaneGeometry(1, 1, 1, 2)
    card.translate(0, 0.5, 0)
    const parts: THREE.BufferGeometry[] = []
    for (let k = 0; k < 3; k++) parts.push(card.clone().rotateY((k * Math.PI) / 3))
    const geo = mergeSimple(parts)
    const offsets = new Float32Array(count * 4)
    const rnd = mulberry32(77)
    for (let i = 0; i < count; i++) {
      offsets[i * 4] = rnd() * 2 * R; offsets[i * 4 + 1] = rnd() * 2 * R
      offsets[i * 4 + 2] = rnd(); offsets[i * 4 + 3] = rnd() * Math.PI * 2
    }
    geo.setAttribute('aOff', new THREE.InstancedBufferAttribute(offsets, 4))
    const w = g.kind === 'shrub' ? 1.3 : g.kind === 'fern' ? 1.5 : 1.1
    this.mat = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      uniforms: {
        ...WORLD_UNIFORMS, uMap: { value: this.map }, uGrid: { value: this.tex }, uFocus: { value: new THREE.Vector3() },
        uR: { value: R }, uH: { value: g.height }, uW: { value: w }, uC1: { value: new THREE.Color(g.color) }, uC2: { value: new THREE.Color(g.color2) },
        uRes: { value: RES }, uCell: { value: CELL }, uHalf: { value: HALF }, uSnow: { value: 0 },
      },
      vertexShader: `attribute vec4 aOff; uniform sampler2D uGrid; uniform vec3 uFocus; uniform float uR, uH, uW, uRes, uCell, uHalf, uTime, uWind;
        varying vec2 vUv; varying float vShade; varying float vT; varying float vDist; varying vec3 vN;
        vec2 grid(vec2 p){
          vec2 g = clamp((p + uHalf) / uCell, vec2(0.0), vec2(uRes - 1.001));
          ivec2 i = ivec2(floor(g)); vec2 f = g - vec2(i);
          vec2 a = texelFetch(uGrid, i, 0).rg, b = texelFetch(uGrid, i + ivec2(1,0), 0).rg;
          vec2 c = texelFetch(uGrid, i + ivec2(0,1), 0).rg, d = texelFetch(uGrid, i + ivec2(1,1), 0).rg;
          if (f.x + f.y < 1.0) return a + (b - a) * f.x + (c - a) * f.y;
          return d + (c - d) * (1.0 - f.x) + (b - d) * (1.0 - f.y);
        }
        void main(){
          vec2 base = uFocus.xz - uR;
          vec2 p = base + mod(aOff.xy - base, 2.0 * uR);
          vec2 hd = grid(p);
          float dist = length(p - uFocus.xz);
          float fade = 1.0 - smoothstep(uR * 0.7, uR, dist);
          float keep = step(aOff.z, hd.y);
          float s = (0.6 + aOff.z * 0.8) * fade * keep;
          float cs = cos(aOff.w), sn = sin(aOff.w);
          vec3 lp = vec3(position.x * uW, position.y * uH, position.z * uW) * s;
          lp.xz = mat2(cs, -sn, sn, cs) * lp.xz;
          float sway = position.y * position.y * (0.08 + 0.14 * uWind) * s;
          lp.x += sin(uTime * 1.7 + p.x * 0.35 + p.y * 0.2) * sway;
          lp.z += cos(uTime * 1.3 + p.y * 0.31) * sway * 0.6;
          vec3 wp = vec3(p.x, hd.x - 0.05, p.y) + lp;
          vUv = uv; vShade = aOff.z; vT = position.y;
          vN = normalize(vec3(sin(aOff.w) * 0.3, 1.0, cos(aOff.w) * 0.3));
          vec4 mv = viewMatrix * vec4(wp, 1.0);
          vDist = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `uniform sampler2D uMap; uniform vec3 uC1, uC2, uSunColor, uAmbient, uSunDir; varying vec2 vUv; varying float vShade; varying float vT; varying float vDist; varying vec3 vN;
        ${FOG_GLSL}
        void main(){
          vec4 t = texture2D(uMap, vUv);
          if (t.a < 0.45) discard;
          vec3 c = mix(uC1, uC2, vShade) * t.r * 1.15;
          float ao = 0.55 + 0.45 * vT;
          float diff = max(dot(vN, uSunDir), 0.0) * 0.8 + 0.2;
          vec3 col = c * ao * (uAmbient * 1.1 + uSunColor * diff * 0.95);
          gl_FragColor = vec4(applyFog(col, vDist), 1.0);
          #include <colorspace_fragment>
        }`,
    })
    this.mesh = new THREE.InstancedMesh(geo, this.mat, count)
    this.mesh.frustumCulled = false
    this.mesh.name = 'groundcover'
  }

  update(focus: THREE.Vector3): void {
    this.mat.uniforms.uFocus.value.copy(focus)
  }

  dispose(): void {
    this.mesh.geometry.dispose()
    this.mat.dispose()
    this.tex.dispose()
    this.map.dispose()
    this.mesh.removeFromParent()
  }
}

/** Merge non-indexed-compatible geometries with identical attributes (position/normal/uv). */
export function mergeSimple(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const names = ['position', 'normal', 'uv']
  const out = new THREE.BufferGeometry()
  let vtx = 0
  const idx: number[] = []
  const arrays: Record<string, number[]> = { position: [], normal: [], uv: [] }
  for (const p of parts) {
    for (const n of names) {
      const a = p.getAttribute(n) as THREE.BufferAttribute | undefined
      if (a) arrays[n].push(...Array.from(a.array as ArrayLike<number>))
    }
    const ix = p.getIndex()
    if (ix) for (let i = 0; i < ix.count; i++) idx.push(ix.getX(i) + vtx)
    else for (let i = 0; i < p.getAttribute('position').count; i++) idx.push(i + vtx)
    vtx += p.getAttribute('position').count
  }
  out.setAttribute('position', new THREE.Float32BufferAttribute(arrays.position, 3))
  if (arrays.normal.length) out.setAttribute('normal', new THREE.Float32BufferAttribute(arrays.normal, 3))
  if (arrays.uv.length) out.setAttribute('uv', new THREE.Float32BufferAttribute(arrays.uv, 2))
  out.setIndex(idx)
  return out
}
