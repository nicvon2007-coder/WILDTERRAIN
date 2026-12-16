import * as THREE from 'three'
import type { BiomeDef, WeatherKind } from './data'
import { clamp, lerp, smoothstep } from './noise'

/** Uniforms shared by every custom shader (grass, impostors, particles) so lighting matches. */
export const WORLD_UNIFORMS = {
  uSunDir: { value: new THREE.Vector3(0.4, 0.8, 0.3).normalize() },
  uSunColor: { value: new THREE.Color(1, 1, 1) },
  uAmbient: { value: new THREE.Color(0.4, 0.42, 0.45) },
  uFogColor: { value: new THREE.Color(0.7, 0.75, 0.8) },
  uFogDensity: { value: 0.0015 },
  uTime: { value: 0 },
  uWind: { value: 0.5 },
}

/** GLSL helpers matching the scene's FogExp2 so custom shaders blend into the haze. */
export const FOG_GLSL = `
uniform vec3 uFogColor; uniform float uFogDensity;
vec3 applyFog(vec3 c, float dist){ float f = 1.0 - exp(-uFogDensity*uFogDensity*dist*dist); return mix(c, uFogColor, clamp(f,0.0,1.0)); }`

export const WEATHER_INFO: Record<WeatherKind, { name: string; cloud: number; fog: number; wind: number; light: number }> = {
  clear: { name: 'Clear', cloud: 0.18, fog: 1, wind: 0.35, light: 1 },
  cloudy: { name: 'Overcast', cloud: 0.62, fog: 1.25, wind: 0.6, light: 0.72 },
  rain: { name: 'Rain', cloud: 0.85, fog: 1.7, wind: 0.9, light: 0.55 },
  snow: { name: 'Snowfall', cloud: 0.8, fog: 2.0, wind: 0.6, light: 0.68 },
  sandstorm: { name: 'Sandstorm', cloud: 0.5, fog: 5.0, wind: 1.6, light: 0.7 },
  fog: { name: 'Mist', cloud: 0.45, fog: 3.6, wind: 0.2, light: 0.8 },
}

const skyVert = `varying vec3 vDir; void main(){ vDir = normalize(position); vec4 p = modelViewMatrix * vec4(position,1.0); gl_Position = projectionMatrix * p; gl_Position.z = gl_Position.w; }`
const skyFrag = `
varying vec3 vDir;
uniform vec3 uZenith, uHorizon, uSunset, uSunDirS, uMoonDir;
uniform float uCloud, uNight, uTimeS, uSunVis;
float h(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x), mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x), f.y); }
float fbm(vec2 p){ float s=0.0, a=0.5; for(int i=0;i<5;i++){ s+=a*n(p); p*=2.03; a*=0.5; } return s; }
void main(){
  vec3 d = normalize(vDir);
  float y = max(d.y, 0.0);
  float sunH = uSunDirS.y;
  vec3 col = mix(uHorizon, uZenith, pow(y, 0.55));
  float sd = max(dot(d, uSunDirS), 0.0);
  // Warm band near the sun at dawn/dusk.
  float dusk = (1.0 - smoothstep(-0.05, 0.35, sunH)) * smoothstep(-0.25, 0.0, sunH);
  col = mix(col, uSunset, dusk * pow(sd, 3.0) * (1.0 - y) * 0.9 + dusk * 0.25 * (1.0 - y));
  // Night.
  vec3 night = mix(vec3(0.012,0.018,0.04), vec3(0.03,0.05,0.09), 1.0 - y);
  col = mix(col, night, uNight);
  // Stars.
  vec2 sp = d.xz / (d.y + 0.3) * 160.0;
  float st = step(0.996, h(floor(sp))) * smoothstep(0.0, 0.3, d.y) * uNight * (1.0 - uCloud);
  col += vec3(st) * 0.9;
  // Sun disc and glow.
  col += vec3(1.0, 0.92, 0.75) * (pow(sd, 900.0) * 18.0 + pow(sd, 12.0) * 0.25) * uSunVis * (1.0 - uCloud * 0.85);
  // Moon.
  float md = max(dot(d, uMoonDir), 0.0);
  col += vec3(0.75,0.8,0.9) * (smoothstep(0.9993, 0.9996, md) * 1.2 + pow(md, 60.0) * 0.06) * uNight;
  // Clouds on a flat layer.
  if (d.y > 0.0) {
    vec2 cp = d.xz / (d.y + 0.08) * 1.4 + vec2(uTimeS * 0.004, uTimeS * 0.0016);
    float c = fbm(cp);
    float cov = smoothstep(1.0 - uCloud - 0.15, 1.0 - uCloud + 0.35, c);
    vec3 cl = mix(vec3(1.0), uHorizon * 0.9, 0.35) * (0.55 + 0.45 * smoothstep(0.3, 0.9, fbm(cp + 1.7)));
    cl = mix(cl, uSunset * 0.9, dusk * 0.5);
    cl *= mix(1.0, 0.08, uNight);
    cl = mix(cl, cl * 0.6, uCloud * 0.6);
    col = mix(col, cl, cov * smoothstep(0.0, 0.12, d.y) * 0.95);
  }
  // Haze toward horizon.
  col = mix(col, uHorizon * mix(1.0, 0.05, uNight), (1.0 - smoothstep(0.0, 0.18, y)) * 0.35);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`

/**
 * Sky dome, sun/moon lighting, fog and weather particles. Time of day runs continuously; the
 * environment map used for vehicle reflections refreshes periodically from the sky shader.
 */
export class Sky {
  readonly sun = new THREE.DirectionalLight(0xffffff, 3)
  readonly hemi = new THREE.HemisphereLight(0xbfd4ff, 0x6b5a45, 0.9)
  readonly fog = new THREE.FogExp2(0xbfcad5, 0.0015)
  private dome: THREE.Mesh
  private domeMat: THREE.ShaderMaterial
  private envScene = new THREE.Scene()
  private pmrem: THREE.PMREMGenerator
  private envRT?: THREE.WebGLRenderTarget
  private envTimer = 0
  hour = 9
  /** In-game hours per real second (24 h in 24 min). */
  rate = 1 / 60
  weather: WeatherKind = 'clear'
  private weatherMix = { cloud: 0.2, fog: 1, wind: 0.4, light: 1 }
  private weatherTimer = 240
  private particles: THREE.Points
  private partMat: THREE.ShaderMaterial
  private partKind = 0
  private partAmount = 0
  biome!: BiomeDef
  /** 0 day .. 1 full night (for UI, headlights, animal behaviour). */
  night = 0
  sunVisible = 1
  lightLevel = 1
  private colors = { zenith: new THREE.Color(), horizon: new THREE.Color(), sunset: new THREE.Color() }

  constructor(private readonly scene: THREE.Scene, renderer: THREE.WebGLRenderer, private readonly shadowSize: number) {
    this.pmrem = new THREE.PMREMGenerator(renderer)
    this.domeMat = new THREE.ShaderMaterial({
      vertexShader: skyVert, fragmentShader: skyFrag, side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uSunset: { value: new THREE.Color() },
        uSunDirS: { value: new THREE.Vector3(0, 1, 0) }, uMoonDir: { value: new THREE.Vector3(0, 1, 0) },
        uCloud: { value: 0.2 }, uNight: { value: 0 }, uTimeS: { value: 0 }, uSunVis: { value: 1 },
      },
    })
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(4000, 32, 16), this.domeMat)
    this.dome.renderOrder = -10
    this.dome.frustumCulled = false
    scene.add(this.dome)
    this.envScene.add(new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), this.domeMat))
    scene.fog = this.fog
    this.sun.castShadow = shadowSize > 0
    this.sun.shadow.mapSize.set(Math.max(512, shadowSize), Math.max(512, shadowSize))
    const sc = this.sun.shadow.camera
    sc.left = -70; sc.right = 70; sc.top = 70; sc.bottom = -70; sc.near = 10; sc.far = 600
    this.sun.shadow.bias = -0.0004
    this.sun.shadow.normalBias = 0.6
    scene.add(this.sun, this.sun.target, this.hemi)
    // Weather particles: 9000 points wrapped in a box around the camera, animated on the GPU.
    const N = 9000
    const pos = new Float32Array(N * 3), seed = new Float32Array(N)
    for (let i = 0; i < N; i++) {
      pos[i * 3] = Math.random() * 60 - 30; pos[i * 3 + 1] = Math.random() * 30; pos[i * 3 + 2] = Math.random() * 60 - 30
      seed[i] = Math.random()
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    this.partMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uCam: { value: new THREE.Vector3() }, uKind: { value: 0 }, uAmount: { value: 0 }, uT: { value: 0 }, uLight: { value: 1 }, uPx: { value: 1 } },
      vertexShader: `attribute float aSeed; uniform vec3 uCam; uniform float uKind, uAmount, uT, uPx; varying float vA; varying float vKind;
        void main(){
          vec3 p = position;
          float speed = uKind < 0.5 ? 18.0 : uKind < 1.5 ? 1.6 : 3.0;
          p.y = mod(p.y - uT * speed * (0.8 + aSeed*0.4), 30.0);
          if (uKind > 0.5 && uKind < 1.5) { p.x += sin(uT*0.9 + aSeed*30.0) * 0.8; p.z += cos(uT*0.7 + aSeed*20.0) * 0.8; }
          if (uKind > 1.5) { p.x += uT * 14.0 * (0.7 + aSeed*0.6); p.y = mod(position.y + sin(uT + aSeed*10.0)*2.0, 12.0); }
          vec3 w = vec3(mod(p.x - uCam.x + 30.0, 60.0) - 30.0, p.y - 8.0, mod(p.z - uCam.z + 30.0, 60.0) - 30.0) + uCam;
          vec4 mv = modelViewMatrix * vec4(w, 1.0);
          gl_Position = projectionMatrix * mv;
          float size = uKind < 0.5 ? 26.0 : uKind < 1.5 ? 9.0 : 16.0;
          gl_PointSize = size * uPx / max(1.0, -mv.z);
          vA = step(aSeed, uAmount) * smoothstep(30.0, 6.0, length(w - uCam));
          vKind = uKind;
        }`,
      fragmentShader: `varying float vA; varying float vKind; uniform float uLight;
        void main(){
          vec2 c = gl_PointCoord - 0.5;
          float a;
          vec3 col;
          if (vKind < 0.5) { a = (1.0 - smoothstep(0.0, 0.06, abs(c.x))) * (1.0 - smoothstep(0.2, 0.5, abs(c.y))) * 0.45; col = vec3(0.75,0.8,0.86); }
          else if (vKind < 1.5) { a = 1.0 - smoothstep(0.15, 0.5, length(c)); col = vec3(1.0); }
          else { a = (1.0 - smoothstep(0.0, 0.5, length(c))) * 0.35; col = vec3(0.85,0.68,0.45); }
          if (a * vA < 0.01) discard;
          gl_FragColor = vec4(col * uLight, a * vA);
        }`,
    })
    this.particles = new THREE.Points(g, this.partMat)
    this.particles.frustumCulled = false
    this.particles.renderOrder = 5
    scene.add(this.particles)
  }

  setBiome(b: BiomeDef, hour: number, weather?: WeatherKind): void {
    this.biome = b
    this.hour = hour
    this.colors.zenith.set(b.sky.zenith); this.colors.horizon.set(b.sky.horizon); this.colors.sunset.set(b.sky.sunset)
    this.setWeather(weather ?? b.weather[0], true)
    this.envTimer = 0
  }

  setWeather(w: WeatherKind, instant = false): void {
    this.weather = w
    this.weatherTimer = 200 + Math.random() * 200
    if (instant) Object.assign(this.weatherMix, WEATHER_INFO[w])
    this.partKind = w === 'rain' ? 0 : w === 'snow' ? 1 : w === 'sandstorm' ? 2 : this.partKind
    this.envTimer = 0
  }

  cycleWeather(): void {
    const list = this.biome.weather
    const next = list[Math.floor(Math.random() * list.length)]
    this.setWeather(next)
  }

  get weatherName(): string { return WEATHER_INFO[this.weather].name }
  get wind(): number { return this.weatherMix.wind }
  get rain(): number { return this.weather === 'rain' ? this.partAmount : 0 }

  update(dt: number, camPos: THREE.Vector3, focus: THREE.Vector3, renderer: THREE.WebGLRenderer, pixelRatio: number, paused: boolean): void {
    if (!paused) {
      this.hour = (this.hour + dt * this.rate) % 24
      this.weatherTimer -= dt
      if (this.weatherTimer < 0) this.cycleWeather()
    }
    const target = WEATHER_INFO[this.weather]
    const k = 1 - Math.exp(-dt * 0.15)
    this.weatherMix.cloud = lerp(this.weatherMix.cloud, target.cloud, k)
    this.weatherMix.fog = lerp(this.weatherMix.fog, target.fog, k)
    this.weatherMix.wind = lerp(this.weatherMix.wind, target.wind, k)
    this.weatherMix.light = lerp(this.weatherMix.light, target.light, k)
    const wantParticles = this.weather === 'rain' || this.weather === 'snow' || this.weather === 'sandstorm' ? 1 : 0
    this.partAmount = lerp(this.partAmount, wantParticles, 1 - Math.exp(-dt * 0.4))
    // Sun path: rises in the east (+X) at 6:00, peaks at noon tilted south.
    const t = ((this.hour - 6) / 12) * Math.PI
    const sunDir = new THREE.Vector3(Math.cos(t), Math.sin(t) * 0.92, 0.35).normalize()
    const moonDir = sunDir.clone().multiplyScalar(-1).setY(Math.max(0.25, -sunDir.y))
    moonDir.normalize()
    const sunH = sunDir.y
    this.night = 1 - smoothstep(-0.18, 0.06, sunH)
    this.sunVisible = smoothstep(-0.04, 0.08, sunH)
    const wl = this.weatherMix.light
    const dusk = (1 - smoothstep(0.0, 0.3, sunH)) * smoothstep(-0.12, 0.02, sunH)
    // Directional light follows the sun by day and the moon by night.
    const lightDir = this.sunVisible > 0.02 ? sunDir : moonDir
    const sunCol = new THREE.Color(1, 0.96, 0.9).lerp(new THREE.Color(1, 0.62, 0.36), dusk)
    const sunInt = this.sunVisible * 3.1 * wl * (1 - this.weatherMix.cloud * 0.45)
    const moonInt = this.night * 0.32
    this.sun.color.copy(this.sunVisible > 0.02 ? sunCol : new THREE.Color(0.55, 0.65, 0.9))
    this.sun.intensity = Math.max(sunInt, moonInt)
    this.sun.position.copy(focus).addScaledVector(lightDir, 250)
    this.sun.target.position.copy(focus)
    // Texel snapping keeps shadow edges from crawling as the camera moves.
    const snap = 140 / this.shadowSize
    this.sun.target.position.x = Math.round(focus.x / snap) * snap
    this.sun.target.position.z = Math.round(focus.z / snap) * snap
    this.sun.position.x = this.sun.target.position.x + lightDir.x * 250
    this.sun.position.z = this.sun.target.position.z + lightDir.z * 250
    const day = 1 - this.night
    this.hemi.intensity = (0.25 + 0.95 * day) * (0.85 + 0.15 * wl)
    this.hemi.color.set(this.biome.sky.zenith).lerp(new THREE.Color(1, 1, 1), 0.45).lerp(new THREE.Color(0.25, 0.32, 0.55), this.night)
    this.hemi.groundColor.set(this.biome.palette.dirt).multiplyScalar(0.8).lerp(new THREE.Color(0.05, 0.05, 0.08), this.night)
    this.lightLevel = clamp(this.sun.intensity / 3.1 + this.hemi.intensity * 0.3, 0.12, 1.2)
    // Sky colours, dimmed by weather.
    const grey = new THREE.Color(0.62, 0.65, 0.68)
    const cloud = this.weatherMix.cloud
    const zen = this.colors.zenith.clone().lerp(grey, cloud * 0.7)
    const hor = this.colors.horizon.clone().lerp(grey, cloud * 0.5)
    if (this.weather === 'sandstorm') hor.lerp(new THREE.Color('#c89c66'), 0.7), zen.lerp(new THREE.Color('#b98e5c'), 0.6)
    const u = this.domeMat.uniforms
    u.uZenith.value.copy(zen).multiplyScalar(0.25 + 0.75 * day)
    u.uHorizon.value.copy(hor).lerp(this.colors.sunset, dusk * 0.55).multiplyScalar(0.3 + 0.7 * day)
    u.uSunset.value.copy(this.colors.sunset)
    u.uSunDirS.value.copy(sunDir)
    u.uMoonDir.value.copy(moonDir)
    u.uCloud.value = cloud
    u.uNight.value = this.night
    u.uTimeS.value += paused ? 0 : dt
    u.uSunVis.value = this.sunVisible
    this.dome.position.copy(camPos)
    // Fog.
    const fogCol = hor.clone().lerp(this.colors.sunset, dusk * 0.35).multiplyScalar(0.12 + 0.88 * day)
    if (this.weather === 'sandstorm') fogCol.lerp(new THREE.Color('#b8925f').multiplyScalar(0.3 + 0.7 * day), 0.6)
    this.fog.color.copy(fogCol)
    this.fog.density = this.biome.fog * this.weatherMix.fog * (1 + this.night * 0.4)
    // Shared uniforms for custom shaders.
    WORLD_UNIFORMS.uSunDir.value.copy(lightDir)
    WORLD_UNIFORMS.uSunColor.value.copy(this.sun.color).multiplyScalar(this.sun.intensity / 3.1)
    WORLD_UNIFORMS.uAmbient.value.copy(this.hemi.color).multiplyScalar(this.hemi.intensity * 0.55)
    WORLD_UNIFORMS.uFogColor.value.copy(fogCol)
    WORLD_UNIFORMS.uFogDensity.value = this.fog.density
    if (!paused) WORLD_UNIFORMS.uTime.value += dt
    WORLD_UNIFORMS.uWind.value = this.weatherMix.wind
    // Particles.
    const pu = this.partMat.uniforms
    pu.uCam.value.copy(camPos)
    pu.uKind.value = this.partKind
    pu.uAmount.value = this.partAmount * (this.partKind === 1 ? 0.6 : this.partKind === 2 ? 0.8 : 1)
    if (!paused) pu.uT.value += dt
    pu.uLight.value = 0.25 + 0.75 * day
    pu.uPx.value = renderer.domElement.height / 2 / pixelRatio
    this.particles.visible = this.partAmount > 0.01
    // Environment reflections.
    this.envTimer -= dt
    if (this.envTimer <= 0) {
      this.envTimer = 6
      this.envRT?.dispose()
      this.envRT = this.pmrem.fromScene(this.envScene, 0, 0.1, 200)
      this.scene.environment = this.envRT.texture
      this.scene.environmentIntensity = 0.35 + 0.65 * day
    }
  }

  dispose(): void {
    this.envRT?.dispose()
    this.pmrem.dispose()
  }
}
