import * as THREE from 'three'
import { CELL, HALF, RES, WORLD, type TerrainData } from './terrain'
import { Simplex, clamp, smoothstep } from './noise'

/** Procedural tiling textures generated once at boot (no downloads). */
export class TerrainTextures {
  readonly detail: THREE.CanvasTexture
  readonly road: THREE.CanvasTexture
  readonly waterNormal: THREE.CanvasTexture
  constructor() {
    const n = new Simplex(99)
    // Ground detail: fractal grain with pebbles, mean brightness ~0.85.
    {
      const S = 512, c = document.createElement('canvas'); c.width = c.height = S
      const g = c.getContext('2d')!, img = g.createImageData(S, S)
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const u = x / S, v = y / S
        // Tileable 4D-ish trick: sample on a torus via sin/cos.
        const a = u * Math.PI * 2, b = v * Math.PI * 2
        const tx = Math.cos(a) * 1.6, ty = Math.sin(a) * 1.6, tz = Math.cos(b) * 1.6, tw = Math.sin(b) * 1.6
        const f = (s: number) => n.noise(tx * s + tz * 0.37 * s, ty * s + tw * s) * 0.5 + n.noise(tz * s * 1.9, tw * s * 1.9 + tx) * 0.5
        let val = 0.82 + 0.1 * f(1) + 0.06 * f(3) + 0.05 * f(8)
        const peb = n.noise(tx * 14 + 3, ty * 14 + tz * 14)
        if (peb > 0.55) val -= (peb - 0.55) * 0.6
        const i = (y * S + x) * 4, cv = clamp(val, 0, 1) * 255
        img.data[i] = cv; img.data[i + 1] = cv; img.data[i + 2] = cv * 0.98; img.data[i + 3] = 255
      }
      g.putImageData(img, 0, 0)
      this.detail = new THREE.CanvasTexture(c)
      this.detail.wrapS = this.detail.wrapT = THREE.RepeatWrapping
      this.detail.colorSpace = THREE.SRGBColorSpace
      this.detail.anisotropy = 8
    }
    // Dirt road: two tyre ruts, gravel and soft alpha edges.
    {
      const W = 256, H = 512, c = document.createElement('canvas'); c.width = W; c.height = H
      const g = c.getContext('2d')!, img = g.createImageData(W, H)
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const u = x / W, v = y / H
        const b = v * Math.PI * 2
        let val = 0.8 + 0.12 * n.noise(u * 9, Math.cos(b) * 4 + Math.sin(b) * 2) + 0.08 * n.noise(u * 40, Math.cos(b) * 20)
        for (const rc of [0.3, 0.7]) {
          const d = Math.abs(u - rc)
          val -= 0.2 * (1 - smoothstep(0.02, 0.09, d))
        }
        const grit = n.noise(u * 90, Math.sin(b) * 60 + Math.cos(b) * 60)
        if (grit > 0.5) val += (grit - 0.5) * 0.5
        const edge = Math.min(u, 1 - u)
        const alpha = smoothstep(0.0, 0.16 + 0.06 * n.noise(v * 30, u), edge)
        const i = (y * W + x) * 4, cv = clamp(val, 0, 1) * 255
        img.data[i] = cv; img.data[i + 1] = cv * 0.97; img.data[i + 2] = cv * 0.93; img.data[i + 3] = alpha * 255
      }
      g.putImageData(img, 0, 0)
      this.road = new THREE.CanvasTexture(c)
      this.road.wrapS = this.road.wrapT = THREE.RepeatWrapping
      this.road.colorSpace = THREE.SRGBColorSpace
      this.road.anisotropy = 8
    }
    // Water normal map from tileable ripples.
    {
      const S = 256, c = document.createElement('canvas'); c.width = c.height = S
      const g = c.getContext('2d')!, img = g.createImageData(S, S)
      const hgt = new Float32Array(S * S)
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const a = (x / S) * Math.PI * 2, b = (y / S) * Math.PI * 2
        hgt[y * S + x] = n.noise(Math.cos(a) * 2 + 9, Math.sin(a) * 2 + Math.cos(b) * 2) * 0.6 + n.noise(Math.cos(a) * 5, Math.sin(b) * 5 + Math.sin(a) * 5) * 0.4
      }
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
        const hx = hgt[y * S + ((x + 1) % S)] - hgt[y * S + ((x - 1 + S) % S)]
        const hy = hgt[((y + 1) % S) * S + x] - hgt[((y - 1 + S) % S) * S + x]
        const nx = -hx * 3, ny = -hy * 3, nz = 1, l = Math.hypot(nx, ny, nz)
        const i = (y * S + x) * 4
        img.data[i] = (nx / l * 0.5 + 0.5) * 255; img.data[i + 1] = (ny / l * 0.5 + 0.5) * 255; img.data[i + 2] = (nz / l * 0.5 + 0.5) * 255; img.data[i + 3] = 255
      }
      g.putImageData(img, 0, 0)
      this.waterNormal = new THREE.CanvasTexture(c)
      this.waterNormal.wrapS = this.waterNormal.wrapT = THREE.RepeatWrapping
    }
  }
}

const tmpC = new THREE.Color(), tmpC2 = new THREE.Color()

/** All meshes for one biome's ground, roads and water. Dispose when switching region. */
export class TerrainView {
  readonly group = new THREE.Group()
  readonly waterMaterials: THREE.MeshStandardMaterial[] = []
  private waterfallMat?: THREE.ShaderMaterial
  readonly mapCanvas: HTMLCanvasElement
  private disposables: { dispose(): void }[] = []

  constructor(readonly data: TerrainData, tex: TerrainTextures, lowQuality: boolean) {
    const pal = data.biome.palette
    const P = Object.fromEntries(Object.entries(pal).map(([k, v]) => [k, new THREE.Color(v)])) as Record<keyof typeof pal, THREE.Color>
    const n = data.noise
    // ---- main terrain mesh
    const pos = new Float32Array(RES * RES * 3)
    const col = new Float32Array(RES * RES * 3)
    const uv = new Float32Array(RES * RES * 2)
    for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) {
      const k = j * RES + i
      const x = i * CELL - HALF, z = j * CELL - HALF, y = data.h[k]
      pos[k * 3] = x; pos[k * 3 + 1] = y; pos[k * 3 + 2] = z
      uv[k * 2] = x / 9; uv[k * 2 + 1] = z / 9
      this.vertexColor(i, j, P, n, tmpC)
      col[k * 3] = tmpC.r; col[k * 3 + 1] = tmpC.g; col[k * 3 + 2] = tmpC.b
    }
    const idx = new Uint32Array((RES - 1) * (RES - 1) * 6)
    let o = 0
    for (let j = 0; j < RES - 1; j++) for (let i = 0; i < RES - 1; i++) {
      const a = j * RES + i, b = a + 1, c = a + RES, d = c + 1
      idx[o++] = a; idx[o++] = c; idx[o++] = b
      idx[o++] = b; idx[o++] = c; idx[o++] = d
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3))
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2))
    geo.setIndex(new THREE.BufferAttribute(idx, 1))
    geo.computeVertexNormals()
    geo.computeBoundingSphere()
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, map: tex.detail, roughness: 0.96, metalness: 0 })
    mat.onBeforeCompile = shader => {
      // Two detail scales hide texture tiling across the 1.6 km map.
      shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 texelColor = texture2D( map, vMapUv ) * 0.55 + texture2D( map, vMapUv * 0.173 + 0.31 ) * 0.45;
          diffuseColor *= texelColor;
        #endif`)
    }
    const mesh = new THREE.Mesh(geo, mat)
    mesh.receiveShadow = true
    mesh.name = 'terrain'
    this.group.add(mesh)
    this.disposables.push(geo, mat)

    // ---- horizon mountains beyond the playable square
    {
      const S = lowQuality ? 60 : 96, size = 9000
      const g2 = new THREE.PlaneGeometry(size, size, S, S)
      g2.rotateX(-Math.PI / 2)
      const p = g2.attributes.position as THREE.BufferAttribute
      const cc = new Float32Array(p.count * 3)
      const far = data.biome.id === 'himalaya' ? 520 : data.biome.id === 'rainforest' ? 260 : data.biome.id === 'safari' ? 160 : 200
      for (let v = 0; v < p.count; v++) {
        const x = p.getX(v), z = p.getZ(v)
        const m = Math.max(Math.abs(x), Math.abs(z))
        let y: number
        if (m < HALF - 2) y = -60
        else {
          const edge = data.height(clamp(x, -HALF, HALF), clamp(z, -HALF, HALF))
          const t = smoothstep(HALF, HALF + 900, m)
          y = edge * (1 - t) + t * (far * (0.35 + n.ridged(x / 900, z / 900, 4))) + t * 40
        }
        p.setY(v, y)
        const snow = data.biome.id === 'himalaya' ? smoothstep(150, 260, y) : 0
        tmpC.copy(P.rock).lerp(P.grass, data.biome.id === 'desert' ? 0 : 0.35).lerp(P.snow, snow)
        if (data.biome.id === 'desert') tmpC.lerp(P.sand, 0.4)
        cc[v * 3] = tmpC.r; cc[v * 3 + 1] = tmpC.g; cc[v * 3 + 2] = tmpC.b
      }
      g2.setAttribute('color', new THREE.BufferAttribute(cc, 3))
      g2.computeVertexNormals()
      const m2 = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 })
      const ring = new THREE.Mesh(g2, m2)
      ring.name = 'horizon'
      this.group.add(ring)
      this.disposables.push(g2, m2)
    }

    // ---- road ribbon
    {
      const r = data.route
      const across = 5, hw = 4.6
      const vp = new Float32Array(r.length * across * 3), vu = new Float32Array(r.length * across * 2)
      const vc = new Float32Array(r.length * across * 3)
      const roadCol = new THREE.Color(data.biome.id === 'rainforest' ? pal.mud : pal.road)
      let dist = 0
      for (let i = 0; i < r.length; i++) {
        const a = r[Math.max(0, i - 1)], b = r[Math.min(r.length - 1, i + 1)]
        let tx = b.x - a.x, tz = b.z - a.z
        const l = Math.hypot(tx, tz) || 1
        tx /= l; tz /= l
        if (i > 0) dist += Math.hypot(r[i].x - r[i - 1].x, r[i].z - r[i - 1].z)
        for (let k = 0; k < across; k++) {
          const s = (k / (across - 1)) * 2 - 1
          const x = r[i].x - tz * s * hw, z = r[i].z + tx * s * hw
          const q = (i * across + k)
          vp[q * 3] = x; vp[q * 3 + 1] = data.height(x, z) + 0.06; vp[q * 3 + 2] = z
          vu[q * 2] = k / (across - 1); vu[q * 2 + 1] = dist / 10
          const shade = 0.9 + 0.1 * n.noise(x / 30, z / 30)
          vc[q * 3] = roadCol.r * shade; vc[q * 3 + 1] = roadCol.g * shade; vc[q * 3 + 2] = roadCol.b * shade
        }
      }
      const ix: number[] = []
      for (let i = 0; i < r.length - 1; i++) for (let k = 0; k < across - 1; k++) {
        const a = i * across + k, b = a + 1, c = a + across, d = c + 1
        ix.push(a, b, c, b, d, c)
      }
      const g3 = new THREE.BufferGeometry()
      g3.setAttribute('position', new THREE.BufferAttribute(vp, 3))
      g3.setAttribute('uv', new THREE.BufferAttribute(vu, 2))
      g3.setAttribute('color', new THREE.BufferAttribute(vc, 3))
      g3.setIndex(ix)
      g3.computeVertexNormals()
      const m3 = new THREE.MeshStandardMaterial({ map: tex.road, vertexColors: true, transparent: true, depthWrite: false, roughness: 0.97, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 })
      const road = new THREE.Mesh(g3, m3)
      road.receiveShadow = true
      road.renderOrder = 1
      road.name = 'road'
      this.group.add(road)
      this.disposables.push(g3, m3)
    }

    // ---- water surfaces
    const waterMat = () => {
      const nm = tex.waterNormal.clone()
      nm.needsUpdate = true
      nm.repeat.set(WORLD / 24, WORLD / 24)
      const m = new THREE.MeshStandardMaterial({ color: data.biome.water, roughness: 0.08, metalness: 0.05, transparent: true, opacity: 0.86, normalMap: nm, normalScale: new THREE.Vector2(0.35, 0.35), envMapIntensity: 0.9 })
      this.waterMaterials.push(m)
      this.disposables.push(m, nm)
      return m
    }
    if (data.rivers.length) {
      const g4 = new THREE.PlaneGeometry(WORLD, WORLD, 1, 1)
      g4.rotateX(-Math.PI / 2)
      const water = new THREE.Mesh(g4, waterMat())
      water.position.y = data.waterLevel
      water.name = 'water'
      water.renderOrder = 2
      this.group.add(water)
      this.disposables.push(g4)
    }
    for (const p of data.pools) {
      const g5 = new THREE.CircleGeometry(p.r * 1.35, 40)
      g5.rotateX(-Math.PI / 2)
      const m = waterMat()
      ;(m.normalMap as THREE.Texture).repeat.set(p.r / 10, p.r / 10)
      const w = new THREE.Mesh(g5, m)
      w.position.set(p.x, p.level, p.z)
      w.renderOrder = 2
      this.group.add(w)
      this.disposables.push(g5)
    }
    if (data.waterfall) {
      const wf = data.waterfall
      const hgt = wf.top - wf.bottom + 2
      const g6 = new THREE.PlaneGeometry(13, hgt, 1, 12)
      const m6 = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { uTime: { value: 0 }, uLight: { value: 1 } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; vec3 p = position; p.z += sin(uv.y*3.0)*0.6*(1.0-uv.y); gl_Position = projectionMatrix * modelViewMatrix * vec4(p,1.0); }',
        fragmentShader: `varying vec2 vUv; uniform float uTime; uniform float uLight;
          float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
          float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
          void main(){
            float streak = n(vec2(vUv.x*22.0, vUv.y*3.0 + uTime*2.6)) * 0.6 + n(vec2(vUv.x*60.0, vUv.y*8.0 + uTime*4.0)) * 0.4;
            float edge = smoothstep(0.0, 0.18, vUv.x) * (1.0 - smoothstep(0.82, 1.0, vUv.x));
            float a = edge * (0.55 + 0.45*streak);
            vec3 c = mix(vec3(0.62,0.72,0.74), vec3(0.95,0.98,1.0), streak) * uLight;
            gl_FragColor = vec4(c, a * 0.92);
          }`,
      })
      this.waterfallMat = m6
      const fall = new THREE.Mesh(g6, m6)
      fall.position.set(wf.x, (wf.top + wf.bottom) / 2, wf.z)
      fall.rotation.y = wf.yaw
      fall.name = 'waterfall'
      this.group.add(fall)
      this.disposables.push(g6, m6)
    }

    // ---- map image for the minimap / world map
    this.mapCanvas = this.drawMap(col)
  }

  private vertexColor(i: number, j: number, P: Record<string, THREE.Color>, n: Simplex, out: THREE.Color): void {
    const d = this.data, k = j * RES + i
    const x = i * CELL - HALF, z = j * CELL - HALF, y = d.h[k]
    const hL = d.h[j * RES + Math.max(0, i - 1)], hR = d.h[j * RES + Math.min(RES - 1, i + 1)]
    const hD = d.h[Math.max(0, j - 1) * RES + i], hU = d.h[Math.min(RES - 1, j + 1) * RES + i]
    const ny = 1 / Math.sqrt(1 + ((hR - hL) / (2 * CELL)) ** 2 + ((hU - hD) / (2 * CELL)) ** 2)
    const n1 = n.noise(x / 55, z / 55), n2 = n.noise(x / 13 + 5, z / 13 - 2), n3 = n.noise(x / 220 - 4, z / 220 + 8)
    const id = d.biome.id
    out.copy(P.grass).lerp(P.grass2, clamp(0.5 + 0.5 * n1 + 0.25 * n3, 0, 1))
    if (id === 'desert') {
      out.copy(P.sand).lerp(tmpC2.set('#e3b97c'), clamp(0.5 + 0.5 * n1, 0, 1) * 0.6)
      // Wind ripples darken dune leeward slopes slightly.
      out.multiplyScalar(0.93 + 0.07 * n2)
    }
    if (id === 'safari') out.lerp(P.dirt, smoothstep(0.35, 0.75, n1 * 0.6 + n3 * 0.6) * 0.7)
    if (id === 'himalaya') out.lerp(P.dirt, smoothstep(0.4, 0.9, n2) * 0.4)
    if (id === 'rainforest') out.lerp(P.mud, smoothstep(0.45, 0.95, n1) * 0.5)
    // Steep faces become rock.
    const rockT = smoothstep(0.88, 0.7, ny)
    out.lerp(tmpC2.copy(P.rock).multiplyScalar(0.85 + 0.25 * (n2 * 0.5 + 0.5)), rockT)
    // Wet banks near water.
    const wl = d.waterAt(x, z)
    if (wl > -Infinity) out.lerp(P.mud, (1 - smoothstep(wl + 0.2, wl + 2.5, y)) * 0.75)
    // Snow caps.
    if (y > d.snowLine - 30) {
      const s = smoothstep(d.snowLine - 25 + n1 * 15, d.snowLine + 5 + n1 * 15, y) * smoothstep(0.55, 0.8, ny)
      out.lerp(P.snow, s)
    }
    // Road shoulders: compacted dirt under the ribbon.
    const rw = d.road[k]
    if (rw > 0) out.lerp(id === 'rainforest' ? P.mud : P.road, rw * 0.85)
    out.multiplyScalar(1.12)
  }

  private drawMap(col: Float32Array): HTMLCanvasElement {
    const S = 512, c = document.createElement('canvas')
    c.width = c.height = S
    const g = c.getContext('2d')!, img = g.createImageData(S, S)
    const d = this.data
    for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) {
      const i = Math.round((px / (S - 1)) * (RES - 1)), j = Math.round((py / (S - 1)) * (RES - 1))
      const k = j * RES + i
      const hR = d.h[j * RES + Math.min(RES - 1, i + 1)], hD = d.h[Math.min(RES - 1, j + 1) * RES + i]
      const shade = clamp(1 + ((d.h[k] - hR) + (d.h[k] - hD)) * 0.06, 0.55, 1.35)
      let r = col[k * 3] * shade, gg = col[k * 3 + 1] * shade, b = col[k * 3 + 2] * shade
      const x = i * CELL - HALF, z = j * CELL - HALF
      const w = d.waterAt(x, z)
      if (w > d.h[k]) { r = 0.22; gg = 0.42; b = 0.55 }
      const o = (py * S + px) * 4
      img.data[o] = Math.min(255, Math.pow(r, 1 / 2.2) * 235); img.data[o + 1] = Math.min(255, Math.pow(gg, 1 / 2.2) * 235); img.data[o + 2] = Math.min(255, Math.pow(b, 1 / 2.2) * 235); img.data[o + 3] = 255
    }
    g.putImageData(img, 0, 0)
    g.strokeStyle = 'rgba(245,225,190,0.9)'
    g.lineWidth = 2.2
    g.beginPath()
    d.route.forEach((p, i) => {
      const X = ((p.x + HALF) / WORLD) * S, Y = ((p.z + HALF) / WORLD) * S
      if (i === 0) g.moveTo(X, Y); else g.lineTo(X, Y)
    })
    g.stroke()
    return c
  }

  update(time: number, light: number): void {
    for (const m of this.waterMaterials) {
      const nm = m.normalMap!
      nm.offset.set(time * 0.012, time * 0.007)
    }
    if (this.waterfallMat) {
      this.waterfallMat.uniforms.uTime.value = time
      this.waterfallMat.uniforms.uLight.value = light
    }
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose()
    this.group.removeFromParent()
  }
}
