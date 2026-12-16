/**
 * All gameplay tuning in one place. Gameplay reads CONFIG (active values); DEFAULT_CONFIG stays
 * immutable for the dev tuning panel's reset.
 */
export const DEFAULT_CONFIG = {
  player: {
    radius: 0.38,
    walkSpeed: 1.8,
    runSpeed: 4.4,
    sprintSpeed: 7,
    acceleration: 48,
    airControl: 0.35,
    jumpSpeed: 5.4,
    gravity: -16,
    turnSpeed: 10,
  },
  camera: {
    distance: 4.6,
    minDistance: 2,
    maxDistance: 9,
    height: 1.55,
    follow: 10,
    fov: 58,
  },
  vehicle: {
    /** In-game hours per real second. */
    dayRate: 1 / 60,
  },
  wildlife: {
    /** Multiplies every species' alert distance. */
    shyness: 1,
    /** Seconds of calm observation needed to log an observation. */
    observeTime: 4,
  },
} as const

type MutableConfig<T> = { -readonly [K in keyof T]: T[K] extends number ? number : T[K] extends object ? MutableConfig<T[K]> : T[K] }
export const CONFIG: MutableConfig<typeof DEFAULT_CONFIG> = structuredClone(DEFAULT_CONFIG)
