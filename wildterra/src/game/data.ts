/**
 * Static game content: the four expedition regions, wildlife species, vehicles, wardrobe items and
 * progression curves. Pure data + pure functions so it is unit tested without WebGL.
 */
export type BiomeId = 'himalaya' | 'safari' | 'rainforest' | 'desert'
export type Surface = 'grass' | 'dirt' | 'mud' | 'sand' | 'snow' | 'rock' | 'road'
export type WeatherKind = 'clear' | 'cloudy' | 'rain' | 'snow' | 'sandstorm' | 'fog'
export type PropKind = 'pine' | 'acacia' | 'jungletree' | 'rock'

export type BiomeDef = {
  id: BiomeId
  name: string
  subtitle: string
  description: string
  unlockLevel: number
  seed: number
  waterLevel: number
  palette: { grass: string; grass2: string; dirt: string; rock: string; snow: string; sand: string; mud: string; road: string }
  sky: { zenith: string; horizon: string; sunset: string; haze: number }
  fog: number
  water: string
  props: { kind: PropKind; count: number; minScale: number; maxScale: number }[]
  ground: { density: number; color: string; color2: string; height: number; kind: 'grass' | 'fern' | 'shrub' }
  weather: WeatherKind[]
  temp: [number, number]
  startHour: number
  species: string[]
}

export const BIOMES: BiomeDef[] = [
  {
    id: 'himalaya', name: 'Himalayan Wilderness', subtitle: 'Snow passes · pine forests · glacial rivers',
    description: 'Climb rocky switchbacks through pine forest to high snowfields beneath towering peaks.',
    unlockLevel: 1, seed: 1307, waterLevel: 6,
    palette: { grass: '#5d6b3c', grass2: '#7a7b4a', dirt: '#6e5c47', rock: '#6f6d6a', snow: '#e9eef3', sand: '#8c7d66', mud: '#4a3d30', road: '#7a6a55' },
    sky: { zenith: '#3f6fb3', horizon: '#c6d6e6', sunset: '#f0a46a', haze: 0.55 },
    fog: 0.0016, water: '#3e6f7a',
    props: [{ kind: 'pine', count: 2600, minScale: 9, maxScale: 17 }, { kind: 'rock', count: 520, minScale: 1.2, maxScale: 6 }],
    ground: { density: 1, color: '#6c7a40', color2: '#a0985a', height: 0.55, kind: 'grass' },
    weather: ['clear', 'clear', 'cloudy', 'snow', 'fog'], temp: [-8, 9], startHour: 9,
    species: ['red_deer', 'brown_bear', 'snow_leopard'],
  },
  {
    id: 'safari', name: 'African Safari', subtitle: 'Golden grasslands · waterholes · dusty roads',
    description: 'Track herds across the savanna, from acacia woodland to the great waterholes.',
    unlockLevel: 2, seed: 2203, waterLevel: 1.5,
    palette: { grass: '#a38f4e', grass2: '#c2a964', dirt: '#a0714a', rock: '#8a7360', snow: '#ddd', sand: '#c49a64', mud: '#6b4c33', road: '#b07f55' },
    sky: { zenith: '#4a7fc4', horizon: '#e4d8bf', sunset: '#f7924a', haze: 0.7 },
    fog: 0.0011, water: '#4d6a5a',
    props: [{ kind: 'acacia', count: 900, minScale: 8, maxScale: 15 }, { kind: 'rock', count: 260, minScale: 1.5, maxScale: 7 }],
    ground: { density: 1.15, color: '#b39a55', color2: '#d4bd78', height: 0.8, kind: 'grass' },
    weather: ['clear', 'clear', 'cloudy', 'fog', 'rain'], temp: [22, 34], startHour: 7,
    species: ['elephant', 'zebra', 'giraffe', 'kudu'],
  },
  {
    id: 'rainforest', name: 'Tropical Rainforest', subtitle: 'Dense canopy · waterfalls · muddy trails',
    description: 'Wade rivers and churn through mud under a towering canopy alive with sound.',
    unlockLevel: 4, seed: 3119, waterLevel: 4,
    palette: { grass: '#3d5a26', grass2: '#55702e', dirt: '#5e4630', rock: '#5a5a50', snow: '#ddd', sand: '#7d6a4a', mud: '#3f2f22', road: '#4f3a28' },
    sky: { zenith: '#5a86b0', horizon: '#c9d8cf', sunset: '#e9a06a', haze: 0.85 },
    fog: 0.0026, water: '#46603f',
    props: [{ kind: 'jungletree', count: 2400, minScale: 12, maxScale: 22 }, { kind: 'rock', count: 260, minScale: 1.2, maxScale: 5 }],
    ground: { density: 1.4, color: '#3f6a2a', color2: '#6f8f3a', height: 0.9, kind: 'fern' },
    weather: ['cloudy', 'rain', 'clear', 'fog', 'rain'], temp: [24, 31], startHour: 8,
    species: ['bengal_tiger', 'asian_elephant', 'sambar', 'sun_bear'],
  },
  {
    id: 'desert', name: 'Lost Desert', subtitle: 'Sand seas · red mesas · hidden oasis',
    description: 'Cross towering dunes and wind-carved mesas in search of the lost oasis.',
    unlockLevel: 6, seed: 4441, waterLevel: -30,
    palette: { grass: '#a08a5a', grass2: '#b89c64', dirt: '#b0784c', rock: '#9a5a3a', snow: '#ddd', sand: '#d9a96b', mud: '#8a6240', road: '#b98a5c' },
    sky: { zenith: '#3f78c8', horizon: '#ecd9b8', sunset: '#f68a43', haze: 0.75 },
    fog: 0.0009, water: '#3f7a78',
    props: [{ kind: 'rock', count: 520, minScale: 2, maxScale: 9 }, { kind: 'acacia', count: 60, minScale: 6, maxScale: 10 }],
    ground: { density: 0.25, color: '#9c8a55', color2: '#7c6c40', height: 0.5, kind: 'shrub' },
    weather: ['clear', 'clear', 'sandstorm', 'cloudy', 'clear'], temp: [18, 44], startHour: 8,
    species: ['camel', 'oryx'],
  },
]
export const biomeById = (id: BiomeId) => BIOMES.find(b => b.id === id)!

export type ModelId = 'deer' | 'elephant' | 'zebra' | 'giraffe' | 'tiger' | 'bear' | 'camel'
export type CallKind = 'deer' | 'elephant' | 'zebra' | 'giraffe' | 'tiger' | 'bear' | 'camel'
export type SpeciesDef = {
  id: string; name: string; latin: string; biome: BiomeId; model: ModelId
  /** Real-world size: multiplier on the normalized (~1 unit) model. */
  scale: number
  tint?: string; tintAmount?: number
  walk: number; run: number
  /** On-foot distance at which the animal becomes alert; it flees at ~60% of this. */
  alert: number
  herd: [number, number]; groups: number
  temperament: 'grazer' | 'browser' | 'predator' | 'giant'
  call: CallKind
  fact: string
}
export const SPECIES: SpeciesDef[] = [
  { id: 'red_deer', name: 'Himalayan Red Deer', latin: 'Cervus hanglu', biome: 'himalaya', model: 'deer', scale: 2.1, walk: 1.4, run: 9, alert: 45, herd: [3, 6], groups: 6, temperament: 'grazer', call: 'deer', fact: 'Stags carry antlers with up to 16 tines and bugle across the valleys in autumn.' },
  { id: 'brown_bear', name: 'Himalayan Brown Bear', latin: 'Ursus arctos isabellinus', biome: 'himalaya', model: 'bear', scale: 2.4, walk: 1.1, run: 7, alert: 60, herd: [1, 2], groups: 4, temperament: 'predator', call: 'bear', fact: 'One of the rarest bears on Earth. Keep 100 m away and never approach cubs.' },
  { id: 'snow_leopard', name: 'Snow Leopard', latin: 'Panthera uncia', biome: 'himalaya', model: 'tiger', scale: 2.1, tint: '#d9d6cc', tintAmount: 0.75, walk: 1.2, run: 9, alert: 70, herd: [1, 1], groups: 3, temperament: 'predator', call: 'tiger', fact: 'The "ghost of the mountains" uses its thick tail for balance and warmth.' },
  { id: 'elephant', name: 'African Elephant', latin: 'Loxodonta africana', biome: 'safari', model: 'elephant', scale: 3.8, walk: 1.3, run: 5, alert: 40, herd: [3, 6], groups: 5, temperament: 'giant', call: 'elephant', fact: 'The largest land animal. Herds are led by the oldest female, the matriarch.' },
  { id: 'zebra', name: 'Plains Zebra', latin: 'Equus quagga', biome: 'safari', model: 'zebra', scale: 2.3, walk: 1.5, run: 11, alert: 45, herd: [4, 8], groups: 6, temperament: 'grazer', call: 'zebra', fact: 'No two zebras share the same stripe pattern.' },
  { id: 'giraffe', name: 'Masai Giraffe', latin: 'Giraffa tippelskirchi', biome: 'safari', model: 'giraffe', scale: 5.2, walk: 1.2, run: 8, alert: 50, herd: [2, 5], groups: 5, temperament: 'browser', call: 'giraffe', fact: 'A giraffe\'s heart pumps blood two metres up its neck to the brain.' },
  { id: 'kudu', name: 'Greater Kudu', latin: 'Tragelaphus strepsiceros', biome: 'safari', model: 'deer', scale: 2.0, tint: '#9b8a72', tintAmount: 0.55, walk: 1.4, run: 10, alert: 50, herd: [2, 5], groups: 4, temperament: 'grazer', call: 'deer', fact: 'Bulls grow spiralling horns over six years. Kudu can clear a 2.5 m fence.' },
  { id: 'bengal_tiger', name: 'Bengal Tiger', latin: 'Panthera tigris tigris', biome: 'rainforest', model: 'tiger', scale: 3.0, walk: 1.3, run: 9, alert: 70, herd: [1, 1], groups: 4, temperament: 'predator', call: 'tiger', fact: 'A tiger\'s roar can be heard 3 km away. Observe from a vehicle when possible.' },
  { id: 'asian_elephant', name: 'Asian Elephant', latin: 'Elephas maximus', biome: 'rainforest', model: 'elephant', scale: 3.0, tint: '#5c5650', tintAmount: 0.45, walk: 1.2, run: 4.5, alert: 40, herd: [2, 5], groups: 4, temperament: 'giant', call: 'elephant', fact: 'Smaller ears than its African cousin. Forest elephants shape the jungle paths.' },
  { id: 'sambar', name: 'Sambar Deer', latin: 'Rusa unicolor', biome: 'rainforest', model: 'deer', scale: 2.1, tint: '#5e4632', tintAmount: 0.6, walk: 1.3, run: 9, alert: 40, herd: [2, 5], groups: 5, temperament: 'grazer', call: 'deer', fact: 'Sambar stamp and give a loud "honk" alarm call when a tiger is near.' },
  { id: 'sun_bear', name: 'Sun Bear', latin: 'Helarctos malayanus', biome: 'rainforest', model: 'bear', scale: 1.5, tint: '#2a2622', tintAmount: 0.8, walk: 1.0, run: 6, alert: 45, herd: [1, 1], groups: 4, temperament: 'predator', call: 'bear', fact: 'The smallest bear, with a 25 cm tongue for raiding bees\' nests.' },
  { id: 'camel', name: 'Dromedary Camel', latin: 'Camelus dromedarius', biome: 'desert', model: 'camel', scale: 3.0, walk: 1.3, run: 7, alert: 35, herd: [3, 7], groups: 6, temperament: 'giant', call: 'camel', fact: 'A camel can drink 100 litres of water in ten minutes.' },
  { id: 'oryx', name: 'Arabian Oryx', latin: 'Oryx leucoryx', biome: 'desert', model: 'deer', scale: 1.9, tint: '#e6dccb', tintAmount: 0.7, walk: 1.4, run: 10, alert: 55, herd: [3, 6], groups: 5, temperament: 'grazer', call: 'deer', fact: 'Its white coat reflects the desert sun; it can sense rain from far away.' },
]
export const speciesById = (id: string) => SPECIES.find(s => s.id === id)

export type VehicleId = 'ridgeback' | 'trailcat' | 'nomad' | 'atlas'
export type VehicleDef = {
  id: VehicleId; name: string; kind: string; blurb: string
  /** Body length in metres; the model is normalized to 1 unit long. */
  length: number
  /** Model-space long axis and the sign that points forward along it. */
  long: 'x' | 'z'; front: 1 | -1
  /** Wheel data in model units: long-axis coordinate of front/rear axles, centre y, radius, outer track. */
  wheel: { front: number; rear: number; y: number; r: number; outer: number; width: number }
  /** Driver door panel in model units along the long axis + height; null = open body (no door). */
  door: { a: number; b: number; y0: number; y1: number } | null
  /** Driver hip position in model units: along long axis, height. */
  seat: { l: number; y: number; w: number }
  unlockLevel: number; price: number
  mass: number; power: number; topSpeed: number; grip: number; travel: number; wading: number
  paint: string
}
export const VEHICLES: VehicleDef[] = [
  {
    id: 'ridgeback', name: 'Ridgeback G4', kind: 'Expedition wagon', blurb: 'Boxy, unstoppable four-door with locking diffs and a full roof rack.',
    length: 4.7, long: 'z', front: 1,
    wheel: { front: 0.322, rear: -0.236, y: -0.148, r: 0.092, outer: 0.212, width: 0.08 },
    door: { a: -0.004, b: 0.196, y0: -0.105, y1: 0.18 }, seat: { l: 0.06, y: -0.02, w: 0.085 },
    unlockLevel: 1, price: 0, mass: 2400, power: 1, topSpeed: 38, grip: 1, travel: 0.26, wading: 0.75, paint: '#5b6346',
  },
  {
    id: 'trailcat', name: 'Trailcat Rubi', kind: 'Open-top crawler', blurb: 'Short wheelbase, huge tyres and no doors: the rock-crawling specialist.',
    length: 4.2, long: 'x', front: 1,
    wheel: { front: 0.348, rear: -0.31, y: -0.157, r: 0.116, outer: 0.272, width: 0.1 },
    door: null, seat: { l: -0.07, y: 0.0, w: 0.1 },
    unlockLevel: 3, price: 4000, mass: 1900, power: 1.05, topSpeed: 34, grip: 1.18, travel: 0.34, wading: 0.85, paint: '#a4482a',
  },
  {
    id: 'nomad', name: 'Nomad 70', kind: 'Overland cruiser', blurb: 'Legendary long-range cruiser with snorkel, ladder and roof cargo.',
    length: 4.9, long: 'x', front: -1,
    wheel: { front: -0.336, rear: 0.251, y: -0.196, r: 0.092, outer: 0.21, width: 0.075 },
    door: { a: -0.169, b: 0.098, y0: -0.17, y1: 0.165 }, seat: { l: -0.02, y: -0.05, w: 0.09 },
    unlockLevel: 5, price: 9000, mass: 2600, power: 1.15, topSpeed: 42, grip: 1.05, travel: 0.28, wading: 1.0, paint: '#c9b089',
  },
  {
    id: 'atlas', name: 'Atlas Workhorse', kind: 'Expedition pickup', blurb: 'Single-cab pickup with snorkel and bull bar; the fastest on dirt.',
    length: 5.3, long: 'x', front: 1,
    wheel: { front: 0.33, rear: -0.266, y: -0.118, r: 0.082, outer: 0.187, width: 0.075 },
    door: { a: -0.039, b: 0.224, y0: -0.095, y1: 0.17 }, seat: { l: 0.06, y: -0.03, w: 0.08 },
    unlockLevel: 8, price: 15000, mass: 2300, power: 1.3, topSpeed: 47, grip: 1.0, travel: 0.27, wading: 1.0, paint: '#3b3d40',
  },
]
export const vehicleById = (id: VehicleId) => VEHICLES.find(v => v.id === id)!

export const PAINTS: { id: string; name: string; color: string }[] = [
  { id: 'glacier', name: 'Glacier White', color: '#e6e4dc' },
  { id: 'sand', name: 'Dune Sand', color: '#c9b089' },
  { id: 'olive', name: 'Expedition Olive', color: '#5b6346' },
  { id: 'rust', name: 'Canyon Rust', color: '#a4482a' },
  { id: 'sky', name: 'Monsoon Blue', color: '#3c5f7e' },
  { id: 'graphite', name: 'Graphite', color: '#3b3d40' },
  { id: 'jungle', name: 'Rainforest Green', color: '#2f5a3a' },
  { id: 'ochre', name: 'Safari Ochre', color: '#c88a2c' },
  { id: 'black', name: 'Midnight Black', color: '#16171a' },
  { id: 'red', name: 'Rescue Red', color: '#b3231e' },
]
export type Finish = 'gloss' | 'satin' | 'matte' | 'metallic'
export const FINISHES: { id: Finish; name: string; roughness: number; metalness: number }[] = [
  { id: 'gloss', name: 'Gloss', roughness: 0.28, metalness: 0.05 },
  { id: 'satin', name: 'Satin', roughness: 0.5, metalness: 0.05 },
  { id: 'matte', name: 'Matte', roughness: 0.85, metalness: 0 },
  { id: 'metallic', name: 'Metallic', roughness: 0.35, metalness: 0.55 },
]
export const RIMS: { id: string; name: string; color: string }[] = [
  { id: 'black', name: 'Satin Black', color: '#202020' },
  { id: 'silver', name: 'Silver', color: '#b8bcc0' },
  { id: 'bronze', name: 'Bronze', color: '#8a6a3a' },
  { id: 'white', name: 'White', color: '#e8e8e8' },
  { id: 'gunmetal', name: 'Gunmetal', color: '#4a4e54' },
]
export type UpgradeId = 'engine' | 'tires' | 'suspension'
export const UPGRADES: { id: UpgradeId; name: string; levels: string[]; prices: number[] }[] = [
  { id: 'engine', name: 'Engine', levels: ['Stock', 'Tuned ECU', 'Turbo kit', 'V8 swap'], prices: [0, 1500, 3500, 7000] },
  { id: 'tires', name: 'Tyres', levels: ['All-season', 'All-terrain', 'Mud-terrain', 'Competition'], prices: [0, 1200, 2800, 5500] },
  { id: 'suspension', name: 'Suspension', levels: ['Stock', '2" lift', 'Long travel', 'Remote reservoir'], prices: [0, 1400, 3000, 6000] },
]
export type AccessoryId = 'lightbar' | 'cargo' | 'jerrycans' | 'snorkel'
export const ACCESSORIES: { id: AccessoryId; name: string; price: number; desc: string }[] = [
  { id: 'lightbar', name: 'LED light bar', price: 800, desc: 'Roof light bar for night driving.' },
  { id: 'cargo', name: 'Roof cargo pack', price: 600, desc: 'Expedition boxes and recovery boards.' },
  { id: 'jerrycans', name: 'Jerry cans', price: 400, desc: 'Side-mounted fuel cans.' },
  { id: 'snorkel', name: 'Raised air intake', price: 1200, desc: '+0.5 m safe wading depth.' },
]

export type VehicleConfig = {
  paint: string; finish: Finish; rim: string
  upgrades: Record<UpgradeId, number>
  accessories: AccessoryId[]
}
export const defaultVehicleConfig = (id: VehicleId): VehicleConfig => ({
  paint: PAINTS.find(p => p.color === vehicleById(id).paint)?.id ?? 'glacier',
  finish: 'gloss', rim: 'black', upgrades: { engine: 0, tires: 0, suspension: 0 }, accessories: [],
})

// ---------------------------------------------------------------- wardrobe
export type SlotId = 'face' | 'hair' | 'hat' | 'skin' | 'jacket' | 'shirt' | 'trousers' | 'shoes' | 'gloves' | 'backpack' | 'glasses'
export type WardrobeItem = { id: string; name: string; color?: string; style?: string; unlock?: { level?: number; species?: number; biome?: BiomeId } }
export const WARDROBE: Record<SlotId, { name: string; items: WardrobeItem[] }> = {
  face: { name: 'Face', items: [
    { id: 'clean', name: 'Clean shaven', style: 'none' },
    { id: 'stubble', name: 'Trail stubble', style: 'stubble' },
    { id: 'beard', name: 'Expedition beard', style: 'beard' },
    { id: 'goatee', name: 'Goatee', style: 'goatee' },
  ] },
  hair: { name: 'Hairstyle', items: [
    { id: 'natural', name: 'Natural', style: 'none', color: '#3a2a1e' },
    { id: 'crop', name: 'Short crop', style: 'crop', color: '#2a1d14' },
    { id: 'tied', name: 'Tied back', style: 'tied', color: '#4a3020' },
    { id: 'long', name: 'Long & loose', style: 'long', color: '#5a3c22' },
    { id: 'silver', name: 'Silver crop', style: 'crop', color: '#a8a6a2' },
  ] },
  hat: { name: 'Headwear', items: [
    { id: 'none', name: 'None', style: 'none' },
    { id: 'cap', name: 'Field cap', style: 'cap', color: '#5b6346' },
    { id: 'bush', name: 'Bush hat', style: 'bush', color: '#9a8560', unlock: { level: 2 } },
    { id: 'beanie', name: 'Wool beanie', style: 'beanie', color: '#8a2f24', unlock: { biome: 'himalaya' } },
    { id: 'shemagh', name: 'Desert shemagh', style: 'shemagh', color: '#d8cdb4', unlock: { level: 6 } },
  ] },
  skin: { name: 'Skin tone', items: [
    { id: 's1', name: 'Fair', color: '#f0c8a8' }, { id: 's2', name: 'Light', color: '#dcae88' },
    { id: 's3', name: 'Medium', color: '#c08a62' }, { id: 's4', name: 'Tan', color: '#9a6a46' },
    { id: 's5', name: 'Brown', color: '#74492e' }, { id: 's6', name: 'Deep', color: '#4e2f1e' },
  ] },
  jacket: { name: 'Jacket', items: [
    { id: 'expedition', name: 'Expedition shell', color: '#4a5a3a' },
    { id: 'glacier', name: 'Glacier parka', color: '#b8452c', unlock: { biome: 'himalaya' } },
    { id: 'savanna', name: 'Savanna field', color: '#b09a6a', unlock: { level: 3 } },
    { id: 'storm', name: 'Storm shell', color: '#2c4a66', unlock: { species: 4 } },
    { id: 'ranger', name: 'Ranger softshell', color: '#3a3a36', unlock: { level: 5 } },
    { id: 'dune', name: 'Dune windbreaker', color: '#c8a26a', unlock: { biome: 'desert' } },
  ] },
  shirt: { name: 'Shirt', items: [
    { id: 'grey', name: 'Merino grey', color: '#6a6a66' }, { id: 'white', name: 'Linen white', color: '#d8d4c8' },
    { id: 'plaid', name: 'Red plaid', color: '#8a2c26' }, { id: 'navy', name: 'Navy tee', color: '#24324a' },
  ] },
  trousers: { name: 'Trousers', items: [
    { id: 'khaki', name: 'Cargo khaki', color: '#a08a62' }, { id: 'olive', name: 'Olive cargo', color: '#4e5434' },
    { id: 'charcoal', name: 'Charcoal tech', color: '#36383a' }, { id: 'sand', name: 'Sand convertible', color: '#c4ad84', unlock: { level: 4 } },
  ] },
  shoes: { name: 'Boots', items: [
    { id: 'brown', name: 'Leather hikers', color: '#5a3a22' }, { id: 'black', name: 'Black tactical', color: '#1e1e1e' },
    { id: 'tan', name: 'Desert tan', color: '#a07a4a', unlock: { level: 3 } }, { id: 'orange', name: 'Alpine orange', color: '#b0501e', unlock: { biome: 'himalaya' } },
  ] },
  gloves: { name: 'Gloves', items: [
    { id: 'black', name: 'Trail gloves', color: '#26262a' }, { id: 'tan', name: 'Leather work', color: '#8a6440' },
    { id: 'none', name: 'No gloves', style: 'none' },
  ] },
  backpack: { name: 'Backpack', items: [
    { id: 'daypack', name: 'Daypack', style: 'none', color: '#5a4a32' },
    { id: 'trek', name: '65 L trekking pack', style: 'trek', color: '#3a5a6a', unlock: { level: 2 } },
    { id: 'photo', name: 'Camera pack', style: 'photo', color: '#2a2a2a', unlock: { species: 3 } },
    { id: 'alpine', name: 'Alpine pack + mat', style: 'alpine', color: '#a43a28', unlock: { biome: 'safari' } },
  ] },
  glasses: { name: 'Sunglasses', items: [
    { id: 'aviator', name: 'Aviators', style: 'aviator' }, { id: 'wrap', name: 'Sport wraps', style: 'wrap' },
    { id: 'glacier', name: 'Glacier goggles', style: 'glacier', unlock: { level: 4 } }, { id: 'none', name: 'None', style: 'none' },
  ] },
}
export type Outfit = Record<SlotId, string>
export const DEFAULT_OUTFIT: Outfit = {
  face: 'stubble', hair: 'natural', hat: 'none', skin: 's2', jacket: 'expedition', shirt: 'grey',
  trousers: 'khaki', shoes: 'brown', gloves: 'black', backpack: 'daypack', glasses: 'aviator',
}
/** Named full outfits; each unlocks when its requirement is met. */
export const OUTFIT_PRESETS: { id: string; name: string; outfit: Partial<Outfit>; unlock?: WardrobeItem['unlock'] }[] = [
  { id: 'classic', name: 'Classic Explorer', outfit: { jacket: 'expedition', trousers: 'khaki', hat: 'none', backpack: 'daypack' } },
  { id: 'alpine', name: 'Himalayan Alpinist', outfit: { jacket: 'glacier', trousers: 'charcoal', hat: 'beanie', shoes: 'orange', backpack: 'alpine', glasses: 'glacier' }, unlock: { biome: 'himalaya' } },
  { id: 'safari', name: 'Safari Guide', outfit: { jacket: 'savanna', trousers: 'sand', hat: 'bush', shoes: 'tan', backpack: 'photo' }, unlock: { biome: 'safari' } },
  { id: 'jungle', name: 'Jungle Ranger', outfit: { jacket: 'ranger', trousers: 'olive', hat: 'cap', shoes: 'black', backpack: 'trek' }, unlock: { biome: 'rainforest' } },
  { id: 'desert', name: 'Desert Nomad', outfit: { jacket: 'dune', trousers: 'sand', hat: 'shemagh', shoes: 'tan', glasses: 'wrap' }, unlock: { biome: 'desert' } },
]

export type UnlockContext = { level: number; species: number; completed: BiomeId[] }
export function isUnlocked(unlock: WardrobeItem['unlock'] | undefined, ctx: UnlockContext): boolean {
  if (!unlock) return true
  if (unlock.level !== undefined && ctx.level < unlock.level) return false
  if (unlock.species !== undefined && ctx.species < unlock.species) return false
  if (unlock.biome !== undefined && !ctx.completed.includes(unlock.biome)) return false
  return true
}
export function unlockText(unlock: WardrobeItem['unlock'] | undefined): string {
  if (!unlock) return ''
  if (unlock.level !== undefined) return `Reach level ${unlock.level}`
  if (unlock.species !== undefined) return `Photograph ${unlock.species} species`
  if (unlock.biome !== undefined) return `Complete ${biomeById(unlock.biome).name}`
  return ''
}

// ---------------------------------------------------------------- progression
export const CHECKPOINTS_PER_BIOME = 10
export const REWARDS = {
  checkpoint: { xp: 150, credits: 400 },
  expedition: { xp: 1200, credits: 3000 },
  newSpecies: { xp: 250, credits: 500 },
  photo: { xp: 40, credits: 120 },
  observe: { xp: 60, credits: 80 },
  camp: { xp: 100, credits: 200 },
}
/** Total XP needed to reach `level` (level 1 = 0 XP). */
export function xpForLevel(level: number): number {
  if (level <= 1) return 0
  return Math.round(400 * Math.pow(level - 1, 1.45))
}
export function levelForXp(xp: number): number {
  let level = 1
  while (level < 50 && xp >= xpForLevel(level + 1)) level++
  return level
}
export function levelProgress(xp: number): { level: number; into: number; span: number } {
  const level = levelForXp(xp)
  const base = xpForLevel(level)
  return { level, into: xp - base, span: xpForLevel(level + 1) - base }
}
/** Photo quality (0..1) from framing: centered and large in frame scores best. */
export function photoScore(ndcX: number, ndcY: number, screenSize: number): number {
  const centre = Math.max(0, 1 - Math.hypot(ndcX, ndcY) / 0.9)
  const size = Math.min(1, screenSize / 0.45)
  return Math.round(Math.min(1, 0.25 + 0.4 * centre + 0.5 * size) * 100) / 100
}
