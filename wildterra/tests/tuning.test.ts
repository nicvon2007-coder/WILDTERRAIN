import { afterEach, describe, expect, it } from 'vitest'
import { CONFIG, DEFAULT_CONFIG } from '../src/game/config'
import { tuning } from '../src/game/tuning'

const defaults = Object.fromEntries(tuning.controls.map(c => [c.id, c.default]))
afterEach(() => {
  tuning.apply(defaults)
  for (const b of ['jump', 'run'] as const) tuning.activate(b)
})

describe('tuning', () => {
  it('validates the whole patch before committing', () => {
    const before = tuning.read()
    for (const patch of [{ 'player.walkSpeed': 2, 'camera.fov': 999 }, { 'player.walkSpeed': 9 }, { 'player.walkSpeed': '2' }, { unknown: 1 },
      { 'player.walkSpeed': 2.95, 'player.runSpeed': 2.5 }]) {
      expect(() => tuning.apply(patch)).toThrow()
      expect(tuning.read()).toEqual(before)
    }
    tuning.apply({ 'player.walkSpeed': 2.2, 'camera.fov': 64 })
    expect(CONFIG.player.walkSpeed).toBe(2.2)
    expect(CONFIG.camera.fov).toBe(64)
    expect(DEFAULT_CONFIG.player.walkSpeed).toBe(1.8)
  })
  it('defers jump and region values to their boundary', () => {
    tuning.apply({ 'player.jumpSpeed': 7, 'wildlife.shyness': 1.5 })
    expect(CONFIG.player.jumpSpeed).toBe(DEFAULT_CONFIG.player.jumpSpeed)
    tuning.activate('jump')
    expect(CONFIG.player.jumpSpeed).toBe(7)
    expect(CONFIG.wildlife.shyness).toBe(DEFAULT_CONFIG.wildlife.shyness)
    tuning.activate('run')
    expect(CONFIG.wildlife.shyness).toBe(1.5)
  })
})
