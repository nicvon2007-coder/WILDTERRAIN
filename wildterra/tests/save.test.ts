import { describe, expect, it } from 'vitest'
import { SAVE_KEY, SaveStore, defaultSave, parseSave } from '../src/engine/save'

describe('save v2', () => {
  it('falls back to defaults on corrupt or foreign data', () => {
    expect(parseSave(null)).toEqual(defaultSave())
    expect(parseSave('{oops')).toEqual(defaultSave())
    expect(parseSave(JSON.stringify({ version: 1, xp: 999 })).xp).toBe(0)
    expect(defaultSave().credits).toBe(1500)
    expect(defaultSave().owned).toEqual(['ridgeback'])
  })
  it('drops unknown ids and clamps values', () => {
    const raw = { ...defaultSave(), biome: 'mars', owned: ['ridgeback', 'tank'], vehicle: 'tank', xp: -40 }
    const d = parseSave(JSON.stringify(raw))
    expect(d.biome).toBe('himalaya')
    expect(d.owned).toEqual(['ridgeback'])
    expect(d.vehicle).toBe('ridgeback')
    expect(d.xp).toBeGreaterThanOrEqual(0)
  })
  it('persists through storage and survives storage errors', () => {
    const mem = new Map<string, string>()
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }
    new SaveStore(storage).update({ musicVolume: 0.3, xp: 420 })
    expect(JSON.parse(mem.get(SAVE_KEY)!).musicVolume).toBe(0.3)
    expect(new SaveStore(storage).data.xp).toBe(420)
    const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('quota') } }
    const store = new SaveStore(broken)
    expect(() => store.update({ muted: true })).not.toThrow()
    expect(store.data.muted).toBe(true)
  })
})
