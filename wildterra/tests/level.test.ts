import { describe, expect, it } from 'vitest'
import { BIOMES, OUTFIT_PRESETS, REWARDS, SPECIES, VEHICLES, WARDROBE, isUnlocked, levelForXp, levelProgress, photoScore, xpForLevel } from '../src/game/data'
import { TerrainData } from '../src/game/terrain'
import { CONFIG } from '../src/game/config'

describe('progression', () => {
  it('levels grow monotonically and progress stays in range', () => {
    for (let l = 1; l < 20; l++) expect(xpForLevel(l + 1)).toBeGreaterThan(xpForLevel(l))
    expect(levelForXp(0)).toBe(1)
    expect(levelForXp(xpForLevel(5))).toBe(5)
    const p = levelProgress(xpForLevel(3) + 10)
    expect(p.level).toBe(3)
    expect(p.into).toBe(10)
  })
  it('one region of checkpoints reaches the next region unlock', () => {
    const xp = REWARDS.checkpoint.xp * 10 + REWARDS.expedition.xp + REWARDS.camp.xp * 3
    expect(levelForXp(xp)).toBeGreaterThanOrEqual(BIOMES[1].unlockLevel)
  })
  it('content is complete and consistent', () => {
    expect(BIOMES).toHaveLength(4)
    expect(VEHICLES).toHaveLength(4)
    for (const b of BIOMES) expect(SPECIES.filter(s => s.biome === b.id).length).toBeGreaterThanOrEqual(2)
    for (const slot of Object.values(WARDROBE)) expect(slot.items.length).toBeGreaterThanOrEqual(2)
    expect(OUTFIT_PRESETS.length).toBeGreaterThanOrEqual(4)
    expect(isUnlocked(undefined, { level: 1, species: 0, completed: [] })).toBe(true)
  })
  it('photo score rewards centred, large subjects', () => {
    expect(photoScore(0, 0, 0.4)).toBeGreaterThan(photoScore(0.8, 0.6, 0.4))
    expect(photoScore(0, 0, 0.4)).toBeGreaterThan(photoScore(0, 0, 0.03))
  })
})

describe('terrain', () => {
  for (const b of BIOMES) {
    it(`${b.id}: camps and checkpoints are on walkable dry land`, () => {
      const t = new TerrainData(b)
      expect(t.camps).toHaveLength(3)
      expect(t.checkpoints).toHaveLength(10)
      for (const p of [...t.camps, ...t.checkpoints]) {
        expect(t.inBounds(p.x, p.z)).toBe(true)
        expect(Number.isFinite(t.height(p.x, p.z))).toBe(true)
        expect(t.waterDepth(p.x, p.z)).toBeLessThan(0.6)
      }
      // Jump clears a 0.5 m step at walk speed.
      expect(CONFIG.player.jumpSpeed ** 2 / (2 * -CONFIG.player.gravity)).toBeGreaterThan(0.5)
    })
  }
})
