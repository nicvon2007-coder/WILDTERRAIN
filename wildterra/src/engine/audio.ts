/**
 * Web Audio mixer: music, SFX and ambience buses. Browsers only allow audio after a user gesture,
 * so call `unlock()` from the first click/key press.
 *
 * Recorded CC0 loops (engine, insects, river, rain) and one-shots (shutter, splash, gallop, birds)
 * are loaded with `loadSet()`; footsteps, wind, doors, UI and animal calls are synthesized.
 */
export type Sfx = 'ui' | 'jump' | 'land' | 'checkpoint' | 'levelup' | 'unlock' | 'door_open' | 'door_close' | 'error' | 'camp' | 'gear' | 'impact' | 'discover'
export type Call = 'deer' | 'elephant' | 'zebra' | 'giraffe' | 'tiger' | 'bear' | 'camel'
export type StepSurface = 'grass' | 'dirt' | 'mud' | 'sand' | 'snow' | 'rock' | 'road' | 'water'

type Loop = { src: AudioBufferSourceNode; gain: GainNode }

export class Audio {
  readonly ctx: AudioContext
  private master: GainNode
  private music: GainNode
  private sfx: GainNode
  private amb: GainNode
  private musicTimer = 0
  private musicOn = false
  private buffers = new Map<string, AudioBuffer>()
  private named = new Map<string, AudioBuffer>()
  private loops = new Map<string, Loop>()
  private noise: AudioBuffer
  private wind?: { src: AudioBufferSourceNode; gain: GainNode; filter: BiquadFilterNode }
  private birdTimer = 2
  private birdLevel = 0

  constructor() {
    this.ctx = new AudioContext()
    this.master = this.ctx.createGain()
    this.music = this.ctx.createGain()
    this.sfx = this.ctx.createGain()
    this.amb = this.ctx.createGain()
    this.music.connect(this.master)
    this.sfx.connect(this.master)
    this.amb.connect(this.sfx)
    const comp = this.ctx.createDynamicsCompressor()
    comp.threshold.value = -14
    comp.ratio.value = 4
    this.master.connect(comp).connect(this.ctx.destination)
    const len = this.ctx.sampleRate * 2
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate)
    const d = this.noise.getChannelData(0)
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1
  }

  get running(): boolean { return this.ctx.state === 'running' }

  unlock(): void {
    if (this.ctx.state === 'suspended') void this.ctx.resume()
  }

  /** Volumes in 0..1. */
  setVolumes(music: number, sfx: number, muted = false): void {
    const t = this.ctx.currentTime
    this.music.gain.setTargetAtTime(muted ? 0 : music * 0.4, t, 0.05)
    this.sfx.gain.setTargetAtTime(muted ? 0 : sfx * 0.9, t, 0.05)
  }

  async load(url: string): Promise<AudioBuffer> {
    const cached = this.buffers.get(url)
    if (cached) return cached
    const data = await (await fetch(url)).arrayBuffer()
    const buffer = await this.ctx.decodeAudioData(data)
    this.buffers.set(url, buffer)
    return buffer
  }

  /** Load named recordings; failures are logged and the game stays silent for that sound. */
  async loadSet(set: Record<string, string>): Promise<void> {
    await Promise.all(Object.entries(set).map(async ([name, url]) => {
      try { this.named.set(name, await this.load(url)) } catch (e) { console.warn('audio', name, e) }
    }))
  }

  playBuffer(buffer: AudioBuffer, bus: 'music' | 'sfx' = 'sfx', loop = false): AudioBufferSourceNode {
    const src = this.ctx.createBufferSource()
    src.buffer = buffer
    src.loop = loop
    src.connect(bus === 'music' ? this.music : this.sfx)
    src.start()
    return src
  }

  /** One-shot recording with gain, stereo pan and rate. */
  playNamed(name: string, gain = 1, pan = 0, rate = 1): void {
    const buf = this.named.get(name)
    if (!buf || !this.running || gain < 0.01) return
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    src.playbackRate.value = rate
    const g = this.ctx.createGain()
    g.gain.value = gain
    const p = this.ctx.createStereoPanner()
    p.pan.value = Math.max(-1, Math.min(1, pan))
    src.connect(g).connect(p).connect(this.sfx)
    src.start()
  }

  private loop(name: string): Loop | undefined {
    let l = this.loops.get(name)
    if (l) return l
    const buf = this.named.get(name)
    if (!buf || !this.running) return undefined
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    src.loop = true
    const gain = this.ctx.createGain()
    gain.gain.value = 0
    src.connect(gain).connect(name.startsWith('engine') ? this.sfx : this.amb)
    src.start(0, Math.random() * buf.duration)
    l = { src, gain }
    this.loops.set(name, l)
    return l
  }

  private setLoop(name: string, gain: number, rate = 1, tc = 0.15): void {
    const l = gain > 0.001 ? this.loop(name) : this.loops.get(name)
    if (!l) return
    const t = this.ctx.currentTime
    l.gain.gain.setTargetAtTime(gain, t, tc)
    l.src.playbackRate.setTargetAtTime(rate, t, 0.08)
  }

  /** Engine sound: low/high loops crossfaded and pitched by rpm (850..5200); load 0..1. */
  setEngine(active: boolean, rpm: number, load: number): void {
    const k = Math.max(0, Math.min(1, (rpm - 850) / 4350))
    const vol = active ? 0.32 + load * 0.25 : 0
    this.setLoop('engine_low', vol * (1 - k * 0.85), 0.75 + k * 0.9, 0.08)
    this.setLoop('engine_high', vol * (0.1 + k * 0.8), 0.6 + k * 0.75, 0.08)
  }

  /** Ambience levels 0..1. `birds` controls the rate of random bird calls. */
  setAmbience(a: { insects: number; river: number; rain: number; wind: number; birds: number }): void {
    this.setLoop('insects_loop', a.insects * 0.35, 1, 1)
    this.setLoop('river_loop', a.river * 0.6, 1, 0.6)
    this.setLoop('rain_loop', a.rain * 0.55, 1, 1)
    this.birdLevel = a.birds
    if (!this.running) return
    if (!this.wind) {
      const src = this.ctx.createBufferSource()
      src.buffer = this.noise
      src.loop = true
      const filter = this.ctx.createBiquadFilter()
      filter.type = 'bandpass'
      filter.Q.value = 0.7
      filter.frequency.value = 400
      const gain = this.ctx.createGain()
      gain.gain.value = 0
      src.connect(filter).connect(gain).connect(this.amb)
      src.start()
      this.wind = { src, gain, filter }
    }
    const t = this.ctx.currentTime
    const gust = 0.75 + 0.25 * Math.sin(t * 0.37) * Math.sin(t * 0.13 + 1)
    this.wind.gain.gain.setTargetAtTime(a.wind * 0.16 * gust, t, 0.8)
    this.wind.filter.frequency.setTargetAtTime(260 + a.wind * 380 * gust, t, 0.8)
  }

  /** Call once per frame for random ambient events. */
  tick(dt: number): void {
    if (!this.running || this.birdLevel <= 0.02) return
    this.birdTimer -= dt * this.birdLevel
    if (this.birdTimer <= 0) {
      this.birdTimer = 3 + Math.random() * 9
      const n = 1 + Math.floor(Math.random() * 4)
      this.playNamed(`bird_${n}`, 0.12 + Math.random() * 0.2, Math.random() * 1.6 - 0.8, 0.9 + Math.random() * 0.2)
    }
  }

  stopLoops(): void {
    for (const [, l] of this.loops) l.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2)
    this.wind?.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.2)
    this.birdLevel = 0
  }

  // ------------------------------------------------------------------ synthesis
  private tone(freq: number, end: number, dur: number, type: OscillatorType, vol: number, delay = 0, out: AudioNode = this.sfx): void {
    const t = this.ctx.currentTime
    const o = this.ctx.createOscillator()
    const g = this.ctx.createGain()
    o.type = type
    o.frequency.setValueAtTime(freq, t + delay)
    o.frequency.exponentialRampToValueAtTime(Math.max(end, 20), t + delay + dur)
    g.gain.setValueAtTime(0.0001, t + delay)
    g.gain.exponentialRampToValueAtTime(vol, t + delay + 0.012)
    g.gain.exponentialRampToValueAtTime(0.0001, t + delay + dur)
    o.connect(g).connect(out)
    o.start(t + delay)
    o.stop(t + delay + dur + 0.05)
  }

  private burst(freq: number, q: number, dur: number, vol: number, delay = 0, type: BiquadFilterType = 'bandpass', out: AudioNode = this.sfx, attack = 0.004): void {
    const t = this.ctx.currentTime + delay
    const src = this.ctx.createBufferSource()
    src.buffer = this.noise
    const f = this.ctx.createBiquadFilter()
    f.type = type
    f.frequency.value = freq
    f.Q.value = q
    const g = this.ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(vol, t + attack)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    src.connect(f).connect(g).connect(out)
    src.start(t, Math.random() * 1.5)
    src.stop(t + dur + 0.05)
  }

  play(name: Sfx): void {
    if (!this.running) return
    switch (name) {
      case 'ui': this.tone(900, 950, 0.05, 'triangle', 0.08); break
      case 'jump': this.burst(900, 0.8, 0.12, 0.08); break
      case 'land': this.burst(260, 0.8, 0.16, 0.3); break
      case 'checkpoint': [587, 784, 1175].forEach((f, i) => this.tone(f, f, 0.5, 'sine', 0.16, i * 0.09)); break
      case 'levelup': [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, f * 1.003, 0.6, 'triangle', 0.14, i * 0.08)); break
      case 'unlock': [440, 660, 880].forEach((f, i) => this.tone(f, f, 0.35, 'sine', 0.14, i * 0.07)); break
      case 'discover': [659, 880, 988, 1319].forEach((f, i) => this.tone(f, f, 0.7, 'sine', 0.12, i * 0.12)); break
      case 'camp': [392, 494, 587].forEach((f, i) => this.tone(f, f, 0.9, 'sine', 0.12, i * 0.15)); break
      case 'door_open': this.burst(1800, 3, 0.05, 0.25); this.burst(500, 1, 0.18, 0.12, 0.03); break
      case 'door_close': this.burst(140, 0.9, 0.22, 0.55); this.burst(2200, 2, 0.04, 0.2); break
      case 'error': this.tone(220, 180, 0.18, 'square', 0.06); break
      case 'gear': this.burst(1200, 4, 0.05, 0.08); break
      case 'impact': this.burst(120, 0.7, 0.35, 0.6); this.burst(900, 1, 0.15, 0.2); break
    }
  }

  /** Footstep tuned by surface; `vol` 0..1 (sprint louder). */
  step(surface: StepSurface, vol = 0.6): void {
    if (!this.running) return
    const v = vol * (0.85 + Math.random() * 0.3)
    switch (surface) {
      case 'snow': this.burst(1400, 0.6, 0.16, 0.16 * v, 0, 'bandpass', this.sfx, 0.03); this.burst(400, 1, 0.1, 0.1 * v); break
      case 'sand': this.burst(2400, 0.5, 0.14, 0.08 * v, 0, 'highpass', this.sfx, 0.02); break
      case 'mud': this.burst(300, 2.5, 0.18, 0.22 * v, 0, 'bandpass', this.sfx, 0.01); this.burst(700, 4, 0.1, 0.06 * v, 0.06); break
      case 'water': this.playNamed('splash', 0.12 * v, 0, 1.3 + Math.random() * 0.3); break
      case 'rock': case 'road': this.burst(1800, 1.2, 0.06, 0.12 * v); this.burst(220, 1, 0.08, 0.14 * v); break
      case 'grass': this.burst(3000, 0.6, 0.12, 0.06 * v, 0, 'highpass', this.sfx, 0.015); this.burst(260, 1, 0.07, 0.12 * v); break
      default: this.burst(900, 0.8, 0.09, 0.12 * v); this.burst(200, 1, 0.08, 0.14 * v); break
    }
  }

  /** Synthesized animal vocalisation at a given distance gain and pan. */
  call(kind: Call, gain: number, pan: number): void {
    if (!this.running || gain < 0.02) return
    const p = this.ctx.createStereoPanner()
    p.pan.value = Math.max(-1, Math.min(1, pan))
    const g = this.ctx.createGain()
    g.gain.value = Math.min(1, gain)
    const lp = this.ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 800 + 7000 * Math.min(1, gain * 1.5)
    g.connect(lp).connect(p).connect(this.sfx)
    const t = this.ctx.currentTime
    const voice = (f0: number, f1: number, f2: number, dur: number, type: OscillatorType, vol: number, vib = 0, delay = 0, formant = 0) => {
      const o = this.ctx.createOscillator()
      o.type = type
      o.frequency.setValueAtTime(f0, t + delay)
      o.frequency.linearRampToValueAtTime(f1, t + delay + dur * 0.4)
      o.frequency.linearRampToValueAtTime(f2, t + delay + dur)
      const og = this.ctx.createGain()
      og.gain.setValueAtTime(0.0001, t + delay)
      og.gain.exponentialRampToValueAtTime(vol, t + delay + dur * 0.15)
      og.gain.setValueAtTime(vol, t + delay + dur * 0.7)
      og.gain.exponentialRampToValueAtTime(0.0001, t + delay + dur)
      let node: AudioNode = og
      if (formant) {
        const bp = this.ctx.createBiquadFilter()
        bp.type = 'bandpass'
        bp.frequency.value = formant
        bp.Q.value = 2
        og.connect(bp)
        node = bp
      }
      if (vib) {
        const lfo = this.ctx.createOscillator()
        const lg = this.ctx.createGain()
        lfo.frequency.value = vib
        lg.gain.value = f1 * 0.04
        lfo.connect(lg).connect(o.frequency)
        lfo.start(t + delay)
        lfo.stop(t + delay + dur + 0.1)
      }
      o.connect(og)
      node.connect(g)
      o.start(t + delay)
      o.stop(t + delay + dur + 0.1)
    }
    const growl = (freq: number, dur: number, vol: number, delay = 0) => this.burst(freq, 3, dur, vol, delay, 'bandpass', g, dur * 0.3)
    switch (kind) {
      case 'deer': voice(500, 1300, 700, 1.4, 'sawtooth', 0.12, 6, 0, 1400); voice(1300, 1500, 900, 0.8, 'sine', 0.06, 0, 0.4); break
      case 'elephant': voice(380, 620, 450, 1.3, 'sawtooth', 0.18, 9, 0, 900); voice(760, 1240, 900, 1.2, 'square', 0.05, 9, 0.05, 1800); break
      case 'zebra': for (let i = 0; i < 4; i++) voice(700, 900, 500, 0.22, 'sawtooth', 0.12, 0, i * 0.26, 1200); break
      case 'giraffe': voice(90, 95, 85, 1.8, 'sine', 0.2, 0, 0); break
      case 'tiger': growl(180, 1.6, 0.5); voice(110, 160, 80, 1.5, 'sawtooth', 0.12, 0, 0, 300); break
      case 'bear': growl(140, 1.3, 0.55); voice(90, 120, 70, 1.2, 'sawtooth', 0.12, 0, 0.05, 250); break
      case 'camel': voice(160, 220, 120, 0.9, 'sawtooth', 0.14, 14, 0, 500); growl(320, 0.8, 0.2, 0.1); break
    }
  }

  /** Shutter: recorded if available, else synthesized. */
  shutter(): void {
    if (this.named.has('shutter')) this.playNamed('shutter', 0.7)
    else { this.burst(4000, 1, 0.04, 0.3); this.burst(2500, 1, 0.05, 0.25, 0.08) }
  }

  /** Generative ambient pad: slow chord changes, scheduled ahead of time. */
  startMusic(): void {
    if (this.musicOn) return
    this.musicOn = true
    const chords = [[220, 277.2, 329.6], [196, 246.9, 293.7], [174.6, 220, 261.6], [196, 261.6, 329.6]]
    let bar = 0
    const schedule = () => {
      if (!this.musicOn) return
      const t = this.ctx.currentTime + 0.05
      const chord = chords[bar % chords.length]
      for (const f of chord) {
        for (const detune of [-7, 7]) {
          const o = this.ctx.createOscillator()
          const g = this.ctx.createGain()
          o.type = 'sine'
          o.frequency.value = f / 2
          o.detune.value = detune
          g.gain.setValueAtTime(0.0001, t)
          g.gain.linearRampToValueAtTime(0.035, t + 2)
          g.gain.linearRampToValueAtTime(0.0001, t + 7.5)
          o.connect(g).connect(this.music)
          o.start(t)
          o.stop(t + 7.7)
        }
      }
      bar += 1
      this.musicTimer = window.setTimeout(schedule, 6500)
    }
    schedule()
  }

  stopMusic(): void {
    this.musicOn = false
    clearTimeout(this.musicTimer)
  }
}
