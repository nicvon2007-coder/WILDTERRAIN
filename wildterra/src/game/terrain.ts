/**
 * Terrain generation and queries (pure TypeScript, no WebGL). Each biome is a 1600 m square
 * heightfield with a dirt road linking the expedition checkpoints, optional rivers, pools and camps.
 * Height queries interpolate exactly like the rendered triangle mesh so wheels and feet sit on it.
 */
import { CHECKPOINTS_PER_BIOME, type BiomeDef, type Surface } from './data'
import { Simplex, clamp, lerp, mulberry32, smoothstep } from './noise'

export const WORLD = 1600
export const HALF = WORLD / 2
export const RES = 401
export const CELL = WORLD / (RES - 1)
const SURFACES: Surface[] = ['grass', 'dirt', 'mud', 'sand', 'snow', 'rock', 'road']

export type P2 = { x: number; z: number }
export type Pool = { x: number; z: number; r: number; level: number }
export type Camp = P2 & { id: string; name: string; yaw: number }

export class TerrainData {
  readonly h = new Float32Array(RES * RES)
  readonly surf = new Uint8Array(RES * RES)
  /** 0..1 road influence per vertex (for colouring). */
  readonly road = new Float32Array(RES * RES)
  readonly noise: Simplex
  route: P2[] = []
  checkpoints: P2[] = []
  camps: Camp[] = []
  rivers: P2[][] = []
  pools: Pool[] = []
  waterfall: { x: number; z: number; yaw: number; top: number; bottom: number } | null = null
  waterLevel: number
  snowLine = 1e9

  constructor(readonly biome: BiomeDef) {
    this.noise = new Simplex(biome.seed)
    this.waterLevel = biome.waterLevel
    this.generate()
  }

  // ------------------------------------------------------------------ base shape
  private base(x: number, z: number): number {
    const n = this.noise
    const edge = smoothstep(600, 790, Math.max(Math.abs(x), Math.abs(z)))
    switch (this.biome.id) {
      case 'himalaya': {
        const hills = 20 + 32 * (n.fbm(x / 420, z / 420, 5) * 0.5 + 0.5)
        const mask = smoothstep(-0.15, 0.55, n.fbm(x / 900 + 7, z / 900 - 3, 3))
        const peaks = n.ridged(x / 320 + 11, z / 320 + 5, 5) * 150 * mask
        return this.waterLevel + 4 + hills + peaks + edge * 260 * (0.7 + 0.3 * n.ridged(x / 160, z / 160, 3))
      }
      case 'safari': {
        const plains = 4 + 5 * (n.fbm(x / 520, z / 520, 4) * 0.5 + 0.5) + 1.8 * n.fbm(x / 90, z / 90, 3)
        const kop = Math.max(0, n.fbm(x / 140 + 3, z / 140 - 9, 3) - 0.42) * 70
        return this.waterLevel + 3 + plains + kop + edge * 110 * (0.6 + 0.4 * n.ridged(x / 200, z / 200, 3))
      }
      case 'rainforest': {
        const hills = 10 + 30 * (n.fbm(x / 300, z / 300, 5) * 0.5 + 0.5) + 14 * n.ridged(x / 150 + 2, z / 150, 4)
        return this.waterLevel + 4 + hills + edge * 170 * (0.6 + 0.4 * n.ridged(x / 150, z / 150, 3))
      }
      case 'desert': {
        const a = (x * 0.8 + z * 0.6) / 210, b = (-x * 0.6 + z * 0.8) / 70
        const duneMask = smoothstep(-0.3, 0.4, n.fbm(x / 700 + 9, z / 700, 3))
        const dunes = n.ridged(a, b, 4) * 26 * duneMask + 6 * n.fbm(x / 160, z / 160, 3)
        let h = 14 + 10 * (n.fbm(x / 600, z / 600, 3) * 0.5 + 0.5) + dunes
        const mesa = n.fbm(x / 260 - 5, z / 260 + 4, 4)
        if (mesa > 0.28) {
          const t = smoothstep(0.28, 0.34, mesa)
          const top = 52 + 8 * n.fbm(x / 80, z / 80, 2)
          const terr = Math.floor(t * 3) / 3
          h = lerp(h, top, Math.min(1, t * 0.85 + terr * 0.15))
        }
        return h + edge * 120 * (0.6 + 0.4 * n.ridged(x / 180, z / 180, 3))
      }
    }
  }

  // ------------------------------------------------------------------ generation
  private generate(): void {
    const rnd = mulberry32(this.biome.seed * 7 + 1)
    const { h } = this
    for (let j = 0; j < RES; j++) {
      for (let i = 0; i < RES; i++) h[j * RES + i] = this.base(i * CELL - HALF, j * CELL - HALF)
    }
    // Rivers: sinuous channels crossing the map, cut into a wide valley at water level.
    if (this.biome.id === 'himalaya' || this.biome.id === 'rainforest') {
      const width = this.biome.id === 'rainforest' ? 16 : 11
      const pts: P2[] = []
      const phase = rnd() * 6
      for (let x = -HALF - 40; x <= HALF + 40; x += 8) {
        const z = 140 * Math.sin(x / 260 + phase) + 60 * this.noise.fbm(x / 300, 3.3, 2) - 60
        pts.push({ x, z })
      }
      this.rivers.push(pts)
      this.carveRiver(pts, width)
    }
    // Checkpoint loop around the map, starting near the base camp.
    const start = this.findFlat({ x: -470, z: -430 }, rnd)
    const cps: P2[] = []
    const a0 = Math.atan2(start.z, start.x)
    for (let k = 1; k <= CHECKPOINTS_PER_BIOME; k++) {
      const a = a0 + (k / (CHECKPOINTS_PER_BIOME + 0.6)) * Math.PI * 2
      const r = 360 + (rnd() - 0.5) * 220
      const p = { x: Math.cos(a) * r, z: Math.sin(a) * r }
      cps.push(this.findFlat(p, rnd))
    }
    this.checkpoints = cps
    // Pools: safari waterholes, desert oasis, rainforest waterfall pool.
    if (this.biome.id === 'safari') {
      for (let k = 0; k < 6; k++) {
        const a = rnd() * Math.PI * 2, r = 120 + rnd() * 450
        this.addPool(Math.cos(a) * r, Math.sin(a) * r, 22 + rnd() * 22)
      }
    }
    if (this.biome.id === 'desert') this.addPool(cps[5].x * 0.55 + 60, cps[5].z * 0.55, 34)
    this.buildRoad(start, cps)
    // Camps: base camp at the trail head and two waypoint camps.
    const campAt = (p: P2, id: string, name: string, toward: P2) => {
      this.flatten(p.x, p.z, id === 'base' ? 40 : 20, 14)
      this.camps.push({ ...p, id, name, yaw: Math.atan2(toward.x - p.x, toward.z - p.z) })
    }
    campAt(start, 'base', 'Base Camp', cps[0])
    const c2 = this.offsetFromRoad(cps[3], 26), c3 = this.offsetFromRoad(cps[7], 26)
    campAt(c2, 'camp2', 'Ridge Camp', cps[3])
    campAt(c3, 'camp3', 'Far Camp', cps[7])
    if (this.biome.id === 'rainforest') this.addWaterfall(rnd)
    this.classify()
  }

  private findFlat(p: P2, rnd: () => number): P2 {
    let best = p, bestScore = 1e9
    for (let k = 0; k < 40; k++) {
      const q = k === 0 ? p : { x: p.x + (rnd() - 0.5) * 160, z: p.z + (rnd() - 0.5) * 160 }
      if (Math.max(Math.abs(q.x), Math.abs(q.z)) > 600) continue
      const hc = this.base(q.x, q.z)
      let slope = 0
      for (const [dx, dz] of [[12, 0], [-12, 0], [0, 12], [0, -12]]) slope += Math.abs(this.sample(q.x + dx, q.z + dz) - hc)
      const wet = this.sample(q.x, q.z) < this.waterLevel + 2 ? 200 : 0
      const score = slope + wet + Math.max(0, hc - 90) * 0.5
      if (score < bestScore) { bestScore = score; best = q }
    }
    return best
  }

  private offsetFromRoad(p: P2, d: number): P2 {
    let k = 0, best = 1e9
    for (let i = 0; i < this.route.length; i++) {
      const q = this.route[i], dd = (q.x - p.x) ** 2 + (q.z - p.z) ** 2
      if (dd < best) { best = dd; k = i }
    }
    const a = this.route[Math.max(0, k - 2)], b = this.route[Math.min(this.route.length - 1, k + 2)]
    const tx = b.x - a.x, tz = b.z - a.z, l = Math.hypot(tx, tz) || 1
    return { x: this.route[k].x - (tz / l) * d, z: this.route[k].z + (tx / l) * d }
  }

  private carveRiver(pts: P2[], width: number): void {
    const valley = width + 70
    this.splatPath(pts, valley, (idx, d) => {
      const wl = this.waterLevel
      const cur = this.h[idx]
      if (d < width) {
        const t = d / width
        this.h[idx] = Math.min(cur, wl - 1.6 * (1 - t * t) - 0.2)
      } else {
        const t = smoothstep(width, valley, d)
        const bank = wl + 0.6 + (d - width) * 0.12
        this.h[idx] = Math.min(cur, lerp(bank, cur, t * t))
      }
    })
  }

  private addPool(x: number, z: number, r: number): void {
    const level = this.sample(x, z) - 1.2
    this.pools.push({ x, z, r, level })
    this.forCells(x, z, r * 1.8, (idx, d) => {
      const cur = this.h[idx]
      if (d < r) this.h[idx] = Math.min(cur, level - 1.4 * (1 - (d / r) ** 2) - 0.15)
      else this.h[idx] = Math.min(cur, lerp(level + 0.3, cur, smoothstep(r, r * 1.8, d)))
    })
  }

  private addWaterfall(rnd: () => number): void {
    const river = this.rivers[0]
    const k = Math.floor(river.length * (0.35 + rnd() * 0.1))
    const a = river[k - 1], b = river[k + 1]
    const tx = b.x - a.x, tz = b.z - a.z, l = Math.hypot(tx, tz) || 1
    const nx = -tz / l, nz = tx / l
    // Plateau beside the river with a sheer face toward the water.
    const cx = river[k].x + nx * 62, cz = river[k].z + nz * 62
    const top = this.waterLevel + 30
    this.forCells(cx, cz, 75, (idx, d, px, pz) => {
      const along = (px - cx) * nx + (pz - cz) * nz
      const t = (1 - smoothstep(38, 75, d)) * smoothstep(-48, -40, along)
      this.h[idx] = Math.max(this.h[idx], lerp(this.h[idx], top + 3 * this.noise.noise(px / 20, pz / 20), t))
    })
    const fx = cx - nx * 44, fz = cz - nz * 44
    this.waterfall = { x: fx, z: fz, yaw: Math.atan2(-nx, -nz), top, bottom: this.waterLevel }
    // Plunge pool at the foot.
    this.forCells(fx - nx * 10, fz - nz * 10, 20, (idx, d) => {
      this.h[idx] = Math.min(this.h[idx], this.waterLevel - 2 * (1 - (d / 20) ** 2))
    })
  }

  private buildRoad(start: P2, cps: P2[]): void {
    const ctrl = [start, ...cps]
    const pts: P2[] = []
    for (let s = 0; s < ctrl.length - 1; s++) {
      const p0 = ctrl[Math.max(0, s - 1)], p1 = ctrl[s], p2 = ctrl[s + 1], p3 = ctrl[Math.min(ctrl.length - 1, s + 2)]
      const len = Math.hypot(p2.x - p1.x, p2.z - p1.z)
      const n = Math.max(4, Math.ceil(len / 2))
      for (let k = 0; k < n; k++) {
        const t = k / n, t2 = t * t, t3 = t2 * t
        const cr = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3)
        // Gentle meander keeps it from looking ruler-straight.
        const wob = this.noise.noise(s * 3.1 + t * 2.2, 0.7) * 14 * Math.sin(t * Math.PI)
        const x = cr(p0.x, p1.x, p2.x, p3.x), z = cr(p0.z, p1.z, p2.z, p3.z)
        const tx = p2.x - p1.x, tz = p2.z - p1.z, l = Math.hypot(tx, tz) || 1
        pts.push({ x: x - (tz / l) * wob, z: z + (tx / l) * wob })
      }
    }
    pts.push(ctrl[ctrl.length - 1])
    this.route = pts
    // Smoothed road elevation profile; fords dip just below the water.
    const raw = pts.map(p => this.sample(p.x, p.z))
    const win = 14
    const prof = raw.map((_, i) => {
      let s = 0, c = 0
      for (let k = -win; k <= win; k++) { const v = raw[clamp(i + k, 0, raw.length - 1)]; s += v; c++ }
      return s / c
    })
    for (let i = 0; i < prof.length; i++) {
      const min = this.waterLevel - 0.35
      if (prof[i] < min) prof[i] = min
      // Cap cut/fill so the road follows big terrain instead of tunnelling.
      prof[i] = clamp(prof[i], raw[i] - 6, raw[i] + 3)
    }
    const best = new Float32Array(RES * RES)
    const target = new Float32Array(RES * RES)
    const hw = 5, shoulder = 9
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      this.forCells(p.x, p.z, hw + shoulder, (idx, d) => {
        const w = 1 - smoothstep(hw - 1, hw + shoulder, d)
        if (w > best[idx]) { best[idx] = w; target[idx] = prof[i] }
        const rw = 1 - smoothstep(hw - 1.5, hw + 1.5, d)
        if (rw > this.road[idx]) this.road[idx] = rw
      })
    }
    for (let idx = 0; idx < best.length; idx++) if (best[idx] > 0) this.h[idx] = lerp(this.h[idx], target[idx], best[idx])
  }

  private flatten(x: number, z: number, r: number, blend: number): void {
    const level = Math.max(this.sample(x, z), this.waterLevel + 1)
    this.forCells(x, z, r + blend, (idx, d) => {
      this.h[idx] = lerp(level, this.h[idx], smoothstep(r, r + blend, d))
    })
  }

  private splatPath(pts: P2[], radius: number, fn: (idx: number, d: number) => void): void {
    const dist = new Float32Array(RES * RES).fill(1e9)
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1]
      const minX = Math.min(a.x, b.x) - radius, maxX = Math.max(a.x, b.x) + radius
      const minZ = Math.min(a.z, b.z) - radius, maxZ = Math.max(a.z, b.z) + radius
      const i0 = clamp(Math.floor((minX + HALF) / CELL), 0, RES - 1), i1 = clamp(Math.ceil((maxX + HALF) / CELL), 0, RES - 1)
      const j0 = clamp(Math.floor((minZ + HALF) / CELL), 0, RES - 1), j1 = clamp(Math.ceil((maxZ + HALF) / CELL), 0, RES - 1)
      const abx = b.x - a.x, abz = b.z - a.z, ll = abx * abx + abz * abz || 1
      for (let j = j0; j <= j1; j++) for (let ii = i0; ii <= i1; ii++) {
        const px = ii * CELL - HALF, pz = j * CELL - HALF
        const t = clamp(((px - a.x) * abx + (pz - a.z) * abz) / ll, 0, 1)
        const d = Math.hypot(px - a.x - abx * t, pz - a.z - abz * t)
        const idx = j * RES + ii
        if (d < dist[idx]) dist[idx] = d
      }
    }
    for (let idx = 0; idx < dist.length; idx++) if (dist[idx] < radius) fn(idx, dist[idx])
  }

  private forCells(x: number, z: number, r: number, fn: (idx: number, d: number, px: number, pz: number) => void): void {
    const i0 = clamp(Math.floor((x - r + HALF) / CELL), 0, RES - 1), i1 = clamp(Math.ceil((x + r + HALF) / CELL), 0, RES - 1)
    const j0 = clamp(Math.floor((z - r + HALF) / CELL), 0, RES - 1), j1 = clamp(Math.ceil((z + r + HALF) / CELL), 0, RES - 1)
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = i * CELL - HALF, pz = j * CELL - HALF
      const d = Math.hypot(px - x, pz - z)
      if (d <= r) fn(j * RES + i, d, px, pz)
    }
  }

  private classify(): void {
    const id = this.biome.id
    this.snowLine = id === 'himalaya' ? this.waterLevel + 95 : 1e9
    for (let j = 0; j < RES; j++) for (let i = 0; i < RES; i++) {
      const idx = j * RES + i
      const x = i * CELL - HALF, z = j * CELL - HALF
      const hh = this.h[idx]
      const ny = this.normalY(i, j)
      const n = this.noise.noise(x / 40, z / 40)
      let s: Surface
      if (this.road[idx] > 0.5) s = id === 'rainforest' ? 'mud' : id === 'desert' ? 'sand' : 'road'
      else if (ny < 0.72) s = 'rock'
      else if (hh > this.snowLine + n * 18) s = 'snow'
      else if (hh < this.waterLevel + 1.2 || this.nearPool(x, z, 1.25)) s = id === 'desert' ? 'sand' : 'mud'
      else if (id === 'desert') s = hh > 45 && ny < 0.9 ? 'rock' : 'sand'
      else if (id === 'safari') s = n > 0.45 ? 'dirt' : 'grass'
      else if (id === 'rainforest') s = n > 0.55 ? 'mud' : 'grass'
      else s = ny < 0.85 ? 'rock' : n > 0.6 ? 'dirt' : 'grass'
      this.surf[idx] = SURFACES.indexOf(s)
    }
  }

  private nearPool(x: number, z: number, k: number): boolean {
    for (const p of this.pools) if ((p.x - x) ** 2 + (p.z - z) ** 2 < (p.r * k) ** 2) return true
    return false
  }

  private normalY(i: number, j: number): number {
    const hL = this.h[j * RES + Math.max(0, i - 1)], hR = this.h[j * RES + Math.min(RES - 1, i + 1)]
    const hD = this.h[Math.max(0, j - 1) * RES + i], hU = this.h[Math.min(RES - 1, j + 1) * RES + i]
    const dx = (hR - hL) / (2 * CELL), dz = (hU - hD) / (2 * CELL)
    return 1 / Math.sqrt(1 + dx * dx + dz * dz)
  }

  // ------------------------------------------------------------------ queries
  /** Bilinear sample used during generation (before triangles matter). */
  private sample(x: number, z: number): number {
    return this.height(x, z)
  }

  /** Terrain height matching the rendered triangles (diagonal from (i+1,j) to (i,j+1)). */
  height(x: number, z: number): number {
    const gx = clamp((x + HALF) / CELL, 0, RES - 1.0001), gz = clamp((z + HALF) / CELL, 0, RES - 1.0001)
    const i = Math.floor(gx), j = Math.floor(gz)
    const fx = gx - i, fz = gz - j
    const h = this.h, k = j * RES + i
    const ha = h[k], hb = h[k + 1], hc = h[k + RES], hd = h[k + RES + 1]
    if (fx + fz < 1) return ha + (hb - ha) * fx + (hc - ha) * fz
    return hd + (hc - hd) * (1 - fx) + (hb - hd) * (1 - fz)
  }

  /** Unit surface normal at (x, z), written into `out`. */
  normal(x: number, z: number, out: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
    const e = 1.2
    const dx = (this.height(x + e, z) - this.height(x - e, z)) / (2 * e)
    const dz = (this.height(x, z + e) - this.height(x, z - e)) / (2 * e)
    const l = Math.sqrt(dx * dx + 1 + dz * dz)
    out.x = -dx / l; out.y = 1 / l; out.z = -dz / l
    return out
  }

  surface(x: number, z: number): Surface {
    const i = clamp(Math.round((x + HALF) / CELL), 0, RES - 1), j = clamp(Math.round((z + HALF) / CELL), 0, RES - 1)
    return SURFACES[this.surf[j * RES + i]]
  }

  roadWeight(x: number, z: number): number {
    const i = clamp(Math.round((x + HALF) / CELL), 0, RES - 1), j = clamp(Math.round((z + HALF) / CELL), 0, RES - 1)
    return this.road[j * RES + i]
  }

  /** Water surface height at (x, z) or -Infinity when dry. */
  waterAt(x: number, z: number): number {
    let level = -Infinity
    if (this.rivers.length) level = this.waterLevel
    for (const p of this.pools) if ((p.x - x) ** 2 + (p.z - z) ** 2 < (p.r * 1.3) ** 2) level = Math.max(level, p.level)
    return level
  }

  waterDepth(x: number, z: number): number {
    const w = this.waterAt(x, z)
    return w === -Infinity ? 0 : Math.max(0, w - this.height(x, z))
  }

  /** Index of the closest route sample to (x, z). */
  nearestRoute(x: number, z: number, from = 0, to = this.route.length): number {
    let best = 1e18, k = from
    for (let i = from; i < to; i++) {
      const p = this.route[i], d = (p.x - x) ** 2 + (p.z - z) ** 2
      if (d < best) { best = d; k = i }
    }
    return k
  }

  inBounds(x: number, z: number, margin = 10): boolean {
    return Math.abs(x) < HALF - margin && Math.abs(z) < HALF - margin
  }
}
