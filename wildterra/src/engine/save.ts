/**
 * Versioned local save. Settings and expedition progress live in one JSON record. Corrupt or
 * foreign data falls back to defaults instead of crashing; unknown ids are dropped.
 */
import {
  ACCESSORIES, BIOMES, DEFAULT_OUTFIT, FINISHES, PAINTS, RIMS, VEHICLES, WARDROBE, defaultVehicleConfig,
  type BiomeId, type Outfit, type SlotId, type VehicleConfig, type VehicleId,
} from '../game/data'

export type Quality = 'low' | 'medium' | 'high'
export type BiomeProgress = { next: number; done: boolean; camps: string[]; completions: number }
export type JournalEntry = { species: string; photos: number; best: number; observed: boolean; thumb: string; at: number }
export type SaveData = {
  version: 2
  musicVolume: number
  sfxVolume: number
  muted: boolean
  sensitivity: number
  invertY: boolean
  quality: Quality
  reducedMotion: boolean
  tutorialDone: boolean
  xp: number
  credits: number
  biome: BiomeId
  progress: Record<BiomeId, BiomeProgress>
  owned: VehicleId[]
  vehicle: VehicleId
  configs: Record<VehicleId, VehicleConfig>
  outfit: Outfit
  journal: Record<string, JournalEntry>
  hour: number
}
export const SAVE_KEY = 'wildterrain.save'

const BIOME_IDS = BIOMES.map(b => b.id)
const VEHICLE_IDS = VEHICLES.map(v => v.id)

export function defaultSave(): SaveData {
  return {
    version: 2,
    musicVolume: 0.5,
    sfxVolume: 0.85,
    muted: false,
    sensitivity: 1,
    invertY: false,
    quality: 'high',
    reducedMotion: false,
    tutorialDone: false,
    xp: 0,
    credits: 1500,
    biome: 'himalaya',
    progress: Object.fromEntries(BIOME_IDS.map(id => [id, { next: 0, done: false, camps: [], completions: 0 }])) as unknown as Record<BiomeId, BiomeProgress>,
    owned: ['ridgeback'],
    vehicle: 'ridgeback',
    configs: Object.fromEntries(VEHICLE_IDS.map(id => [id, defaultVehicleConfig(id)])) as Record<VehicleId, VehicleConfig>,
    outfit: { ...DEFAULT_OUTFIT },
    journal: {},
    hour: -1,
  }
}

const num = (v: unknown, fallback: number, min = -Infinity, max = Infinity) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {})

function parseConfig(id: VehicleId, raw: unknown): VehicleConfig {
  const d = defaultVehicleConfig(id)
  const r = obj(raw)
  const up = obj(r.upgrades)
  return {
    paint: PAINTS.some(p => p.id === r.paint) ? r.paint as string : d.paint,
    finish: FINISHES.some(f => f.id === r.finish) ? r.finish as VehicleConfig['finish'] : d.finish,
    rim: RIMS.some(p => p.id === r.rim) ? r.rim as string : d.rim,
    upgrades: { engine: num(up.engine, 0, 0, 3) | 0, tires: num(up.tires, 0, 0, 3) | 0, suspension: num(up.suspension, 0, 0, 3) | 0 },
    accessories: Array.isArray(r.accessories) ? ACCESSORIES.map(a => a.id).filter(a => (r.accessories as unknown[]).includes(a)) : [],
  }
}

/** Parse untrusted stored JSON into a valid SaveData (pure; unit tested). */
export function parseSave(raw: string | null): SaveData {
  const base = defaultSave()
  if (!raw) return base
  let data: Record<string, unknown>
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return base
    data = parsed as Record<string, unknown>
  } catch {
    return base
  }
  if (data.version !== 2) return base
  const prog = obj(data.progress)
  const progress = { ...base.progress }
  for (const id of BIOME_IDS) {
    const p = obj(prog[id])
    progress[id] = {
      next: num(p.next, 0, 0, 10) | 0,
      done: p.done === true,
      camps: Array.isArray(p.camps) ? (p.camps as unknown[]).filter((c): c is string => typeof c === 'string').slice(0, 8) : [],
      completions: num(p.completions, 0, 0, 999) | 0,
    }
  }
  const owned = Array.isArray(data.owned) ? VEHICLE_IDS.filter(v => (data.owned as unknown[]).includes(v)) : []
  if (!owned.includes('ridgeback')) owned.unshift('ridgeback')
  const cfg = obj(data.configs)
  const configs = Object.fromEntries(VEHICLE_IDS.map(id => [id, parseConfig(id, cfg[id])])) as Record<VehicleId, VehicleConfig>
  const outfitRaw = obj(data.outfit)
  const outfit = { ...DEFAULT_OUTFIT }
  for (const slot of Object.keys(WARDROBE) as SlotId[]) {
    const v = outfitRaw[slot]
    if (typeof v === 'string' && WARDROBE[slot].items.some(i => i.id === v)) outfit[slot] = v
  }
  const journal: Record<string, JournalEntry> = {}
  for (const [k, v] of Object.entries(obj(data.journal))) {
    const e = obj(v)
    journal[k] = {
      species: k, photos: num(e.photos, 0, 0, 1e6) | 0, best: num(e.best, 0, 0, 1), observed: e.observed === true,
      thumb: typeof e.thumb === 'string' && e.thumb.startsWith('data:image/') && e.thumb.length < 60000 ? e.thumb : '',
      at: num(e.at, 0),
    }
  }
  const vehicle = owned.includes(data.vehicle as VehicleId) ? data.vehicle as VehicleId : 'ridgeback'
  return {
    version: 2,
    musicVolume: num(data.musicVolume, base.musicVolume, 0, 1),
    sfxVolume: num(data.sfxVolume, base.sfxVolume, 0, 1),
    muted: data.muted === true,
    sensitivity: num(data.sensitivity, 1, 0.2, 3),
    invertY: data.invertY === true,
    quality: data.quality === 'low' || data.quality === 'medium' || data.quality === 'high' ? data.quality : base.quality,
    reducedMotion: data.reducedMotion === true,
    tutorialDone: data.tutorialDone === true,
    xp: num(data.xp, 0, 0, 1e9) | 0,
    credits: num(data.credits, base.credits, 0, 1e9) | 0,
    biome: BIOME_IDS.includes(data.biome as BiomeId) ? data.biome as BiomeId : 'himalaya',
    progress, owned, vehicle, configs, outfit, journal,
    hour: num(data.hour, -1, -1, 24),
  }
}

export class SaveStore {
  data: SaveData
  constructor(private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | undefined = globalThis.localStorage) {
    let raw: string | null = null
    try {
      raw = this.storage?.getItem(SAVE_KEY) ?? null
    } catch {
      raw = null
    }
    this.data = parseSave(raw)
  }
  update(patch: Partial<SaveData>): void {
    this.data = { ...this.data, ...patch }
    this.flush()
  }
  flush(): void {
    try {
      this.storage?.setItem(SAVE_KEY, JSON.stringify(this.data))
    } catch {
      // Private browsing or quota: drop journal thumbnails and retry once.
      try {
        const lite = { ...this.data, journal: Object.fromEntries(Object.entries(this.data.journal).map(([k, v]) => [k, { ...v, thumb: '' }])) }
        this.storage?.setItem(SAVE_KEY, JSON.stringify(lite))
      } catch { /* keep in-memory */ }
    }
  }
}
