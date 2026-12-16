import * as THREE from 'three'
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { WARDROBE, type Outfit, type SlotId } from './data'
import { clamp, damp } from './noise'

export const CHAR_SCALE = 1.82
export type ClipName = 'idle' | 'walk' | 'run' | 'jump' | 'look_around' | 'jump_down' | 'sit' | 'turn'

/** Body regions used by the customization shader (vertex attribute `aRegion`). */
const R = { head: 0, jacket: 1, trousers: 2, shoes: 3, gloves: 4, pack: 5, shirt: 6 } as const

/**
 * Remove horizontal root motion so clips play in place and the controller owns movement:
 * keep only the component along the parent's world-up axis, around the bind position.
 */
export function stripDrift(clip: THREE.AnimationClip, model: THREE.Object3D): THREE.AnimationClip {
  const c = clip.clone()
  model.updateMatrixWorld(true)
  for (const track of c.tracks) {
    if (!track.name.endsWith('.position')) continue
    const boneName = track.name.slice(0, -'.position'.length)
    const bone = model.getObjectByName(boneName)
    if (!bone || !bone.parent) continue
    if (!/Root|Hip/.test(boneName)) continue
    const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion())
    const upLocal = new THREE.Vector3(0, 1, 0).applyQuaternion(pq.invert()).normalize()
    const rest = bone.position.clone()
    const restPerp = rest.clone().addScaledVector(upLocal, -rest.dot(upLocal))
    const v = track.values
    const p = new THREE.Vector3()
    for (let i = 0; i < v.length; i += 3) {
      p.set(v[i], v[i + 1], v[i + 2])
      const along = p.dot(upLocal)
      p.copy(restPerp).addScaledVector(upLocal, along)
      v[i] = p.x; v[i + 1] = p.y; v[i + 2] = p.z
    }
  }
  return c
}

export type CharacterSource = { scene: THREE.Object3D; clips: THREE.AnimationClip[]; refLum: number[]; headBox: THREE.Box3; torsoBox: THREE.Box3 }

/** Prepare the shared explorer asset once: regions, luminance references, cleaned clips. */
export function prepareCharacter(a: { scene: THREE.Object3D; animations: THREE.AnimationClip[] }, b: { animations: THREE.AnimationClip[] }): CharacterSource {
  const scene = a.scene
  scene.updateMatrixWorld(true)
  let mesh: THREE.SkinnedMesh | undefined
  scene.traverse(o => { if (!mesh && (o as THREE.SkinnedMesh).isSkinnedMesh) mesh = o as THREE.SkinnedMesh })
  const sm = mesh!
  const geo = sm.geometry
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const si = geo.getAttribute('skinIndex') as THREE.BufferAttribute
  const sw = geo.getAttribute('skinWeight') as THREE.BufferAttribute
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute
  const bones = sm.skeleton.bones
  const region = new Float32Array(pos.count)
  const headBox = new THREE.Box3(), torsoBox = new THREE.Box3()
  const v = new THREE.Vector3()
  const toModel = (i: number) => v.fromBufferAttribute(pos, i).applyMatrix4(sm.matrixWorld)
  const dominant = (i: number) => {
    let best = 0, bw = -1
    for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k) } }
    return bones[best]?.name ?? ''
  }
  const names: string[] = []
  for (let i = 0; i < pos.count; i++) {
    const n = dominant(i)
    names.push(n)
    const p = toModel(i)
    if (/Head|Neck/.test(n)) headBox.expandByPoint(p)
    if (/Spine|Waist/.test(n)) torsoBox.expandByPoint(p)
  }
  const torsoMidX = (torsoBox.min.x + torsoBox.max.x) / 2
  const torsoDepth = torsoBox.max.x - torsoBox.min.x
  for (let i = 0; i < pos.count; i++) {
    const n = names[i]
    const p = toModel(i)
    let r: number = R.jacket
    if (/Head|Neck/.test(n)) r = R.head
    else if (/Hand/.test(n)) r = R.gloves
    else if (/Foot|Toe/.test(n)) r = R.shoes
    else if (/Thigh|Calf|Pelvis|Hip|Root/.test(n)) r = R.trousers
    // Baked pack sits behind the torso (character faces +X in model space).
    if ((r === R.jacket) && /Spine|Waist|Clavicle/.test(n) && p.x < torsoMidX - torsoDepth * 0.28) r = R.pack
    // Open collar shows the shirt.
    if (r === R.jacket && /Spine02|Neck/.test(n) && p.y > headBox.min.y - 0.03 && p.x > torsoMidX + torsoDepth * 0.15 && Math.abs(p.z) < 0.035) r = R.shirt
    region[i] = r
  }
  geo.setAttribute('aRegion', new THREE.BufferAttribute(region, 1))
  // Average linear luminance of the texture per region, so tints keep the same brightness.
  const refLum = [0.5, 0.2, 0.35, 0.15, 0.06, 0.1, 0.2]
  const mat = sm.material as THREE.MeshStandardMaterial
  const img = mat.map?.image as (CanvasImageSource & { width: number; height: number }) | undefined
  if (img && img.width) {
    const c = document.createElement('canvas')
    c.width = Math.min(512, img.width); c.height = Math.min(512, img.height)
    const g = c.getContext('2d', { willReadFrequently: true })!
    g.drawImage(img, 0, 0, c.width, c.height)
    const data = g.getImageData(0, 0, c.width, c.height).data
    const sum = new Array(7).fill(0), cnt = new Array(7).fill(0)
    const lin = (x: number) => Math.pow(x / 255, 2.2)
    for (let i = 0; i < pos.count; i += 2) {
      const u = uv.getX(i), w = uv.getY(i)
      const px = clamp(Math.floor(u * c.width), 0, c.width - 1)
      const py = clamp(Math.floor((mat.map!.flipY ? 1 - w : w) * c.height), 0, c.height - 1)
      const o = (py * c.width + px) * 4
      const l = 0.299 * lin(data[o]) + 0.587 * lin(data[o + 1]) + 0.114 * lin(data[o + 2])
      sum[region[i]] += l; cnt[region[i]]++
    }
    for (let r = 0; r < 7; r++) if (cnt[r] > 10) refLum[r] = Math.max(0.02, sum[r] / cnt[r])
  }
  const clips = [...a.animations, ...b.animations].map(c => stripDrift(c, scene))
  return { scene, clips, refLum, headBox, torsoBox }
}

function fabricTexture(): THREE.CanvasTexture {
  const S = 128, c = document.createElement('canvas')
  c.width = c.height = S
  const g = c.getContext('2d')!
  const img = g.createImageData(S, S)
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const weave = ((x % 4 < 2) !== (y % 4 < 2) ? 10 : -10) + (Math.random() - 0.5) * 30
    const o = (y * S + x) * 4
    const v = 200 + weave
    img.data[o] = img.data[o + 1] = img.data[o + 2] = v; img.data[o + 3] = 255
  }
  g.putImageData(img, 0, 0)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(6, 6)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}
let fabric: THREE.CanvasTexture | undefined

const item = (slot: SlotId, id: string) => WARDROBE[slot].items.find(i => i.id === id) ?? WARDROBE[slot].items[0]

/** One playable explorer instance: skinned model, blended clips, outfit and procedural poses. */
export class CharacterRig {
  readonly root = new THREE.Group()
  readonly model: THREE.Object3D
  readonly mixer: THREE.AnimationMixer
  readonly actions = {} as Record<ClipName, THREE.AnimationAction>
  private bones: Record<string, THREE.Bone> = {}
  private u: Record<string, THREE.IUniform>
  private mesh!: THREE.SkinnedMesh
  private headGroup = new THREE.Group()
  private backGroup = new THREE.Group()
  private handGroup = new THREE.Group()
  private cameraProp: THREE.Group
  private weights: Record<ClipName, number> = { idle: 1, walk: 0, run: 0, jump: 0, look_around: 0, jump_down: 0, sit: 0, turn: 0 }
  private pose = { photo: 0, reach: 0, interact: 0, drive: 0, land: 0 }
  private idleTime = 0
  private lookTimer = 0
  outfit!: Outfit

  constructor(src: CharacterSource) {
    this.model = cloneSkinned(src.scene)
    this.model.scale.setScalar(CHAR_SCALE)
    this.model.rotation.y = -Math.PI / 2
    this.root.add(this.model)
    this.model.traverse(o => {
      const m = o as THREE.SkinnedMesh
      if (m.isSkinnedMesh) { this.mesh = m; m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false }
      if ((o as THREE.Bone).isBone) this.bones[o.name] = o as THREE.Bone
    })
    // ---- customization shader
    const mat = (this.mesh.material as THREE.MeshStandardMaterial).clone()
    mat.roughness = 0.82
    mat.metalness = 0
    const u = this.u = {
      uTint: { value: [new THREE.Color(1, 1, 1), new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()] },
      uTintOn: { value: [0, 1, 1, 1, 1, 0, 1] },
      uRef: { value: src.refLum.slice() },
      uSkin: { value: new THREE.Color() }, uHair: { value: new THREE.Color() }, uBeard: { value: 0 },
      uHeadMinY: { value: src.headBox.min.y }, uHeadMaxY: { value: src.headBox.max.y }, uHeadFrontX: { value: src.headBox.max.x },
      uHairHidden: { value: 0 },
    }
    mat.onBeforeCompile = shader => {
      Object.assign(shader.uniforms, u)
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float aRegion; varying float vRegion; varying vec3 vBind;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRegion = aRegion; vBind = position;')
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
        varying float vRegion; varying vec3 vBind;
        uniform vec3 uTint[7]; uniform float uTintOn[7]; uniform float uRef[7];
        uniform vec3 uSkin, uHair; uniform float uBeard, uHeadMinY, uHeadMaxY, uHeadFrontX, uHairHidden;
        float hh(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }`)
        .replace('#include <map_fragment>', `
        #ifdef USE_MAP
          vec4 texelColor = texture2D( map, vMapUv );
          vec3 tc = texelColor.rgb;
          int r = int(vRegion + 0.5);
          float lum = dot(tc, vec3(0.299, 0.587, 0.114));
          float mx = max(tc.r, max(tc.g, tc.b)), mn = min(tc.r, min(tc.g, tc.b));
          float sat = (mx - mn) / max(mx, 1e-3);
          if (r == 0) {
            float hy = (vBind.y - uHeadMinY) / max(uHeadMaxY - uHeadMinY, 1e-3);
            // Skin: warm, mid-bright texels.
            float skin = step(tc.b, tc.g) * step(tc.g, tc.r) * smoothstep(0.12, 0.25, sat) * (1.0 - smoothstep(0.75, 0.9, sat)) * smoothstep(0.03, 0.08, lum);
            // Hair: darker texels on the crown and back of the head.
            float crown = smoothstep(0.62, 0.75, hy) + (1.0 - smoothstep(-0.02, 0.0, vBind.x - (uHeadFrontX - 0.06))) * smoothstep(0.35, 0.5, hy);
            float hair = clamp(crown, 0.0, 1.0) * (1.0 - smoothstep(0.1, 0.25, lum)) * (1.0 - skin * 0.7);
            vec3 skinCol = uSkin * clamp(lum / max(uRef[0], 1e-3), 0.3, 1.6);
            tc = mix(tc, skinCol, skin * (1.0 - hair));
            vec3 hairCol = uHair * clamp(lum / 0.05, 0.4, 1.8);
            tc = mix(tc, mix(hairCol, skinCol, uHairHidden), hair);
            // Facial hair on the jaw.
            float jaw = (1.0 - smoothstep(0.28, 0.4, hy)) * smoothstep(0.1, 0.18, hy) * smoothstep(uHeadFrontX - 0.1, uHeadFrontX - 0.04, vBind.x);
            float grain = hh(floor(vMapUv * 900.0));
            tc = mix(tc, uHair * 0.6, jaw * uBeard * (0.55 + 0.45 * grain) * skin);
          } else if (uTintOn[r] > 0.5) {
            float keep = (1.0 - smoothstep(0.004, 0.012, lum)) * (r == 1 ? 1.0 : 0.0);
            vec3 t = uTint[r] * clamp(lum / max(uRef[r], 1e-3), 0.25, 1.9);
            tc = mix(t, tc, keep);
          }
          diffuseColor *= vec4(tc, texelColor.a);
        #endif`)
    }
    mat.customProgramCacheKey = () => 'wt-explorer'
    this.mesh.material = mat
    // ---- animation
    this.mixer = new THREE.AnimationMixer(this.model)
    for (const clip of src.clips) {
      const name = clip.name as ClipName
      const a = this.mixer.clipAction(clip)
      a.enabled = true
      a.setEffectiveWeight(name === 'idle' ? 1 : 0)
      if (name === 'jump') { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true }
      a.play()
      this.actions[name] = a
    }
    // ---- attachment anchors: author in bind-pose model space, then parent to bones.
    this.model.updateMatrixWorld(true)
    const head = this.findBone('Head'), spine = this.findBone('Spine02'), hand = this.findBone('R_Hand')
    const attach = (group: THREE.Group, bone: THREE.Bone | undefined, at: THREE.Vector3) => {
      if (!bone) return
      const modelInv = new THREE.Matrix4().copy(this.model.matrixWorld).invert()
      const boneModel = new THREE.Matrix4().multiplyMatrices(modelInv, bone.matrixWorld)
      const local = new THREE.Matrix4().copy(boneModel).invert().multiply(new THREE.Matrix4().makeTranslation(at.x, at.y, at.z))
      local.decompose(group.position, group.quaternion, group.scale)
      bone.add(group)
    }
    const hb = src.headBox, tb = src.torsoBox
    attach(this.headGroup, head, new THREE.Vector3((hb.min.x + hb.max.x) / 2, hb.min.y, (hb.min.z + hb.max.z) / 2))
    attach(this.backGroup, spine, new THREE.Vector3(tb.min.x, (tb.min.y + tb.max.y) / 2, 0))
    const handPos = hand ? hand.getWorldPosition(new THREE.Vector3()).applyMatrix4(new THREE.Matrix4().copy(this.model.matrixWorld).invert()) : new THREE.Vector3()
    attach(this.handGroup, hand, handPos)
    this.headDims = { w: hb.max.z - hb.min.z, h: hb.max.y - hb.min.y, d: hb.max.x - hb.min.x, front: hb.max.x - (hb.min.x + hb.max.x) / 2 }
    this.cameraProp = this.buildCameraProp()
    this.handGroup.add(this.cameraProp)
    this.cameraProp.visible = false
    fabric ??= fabricTexture()
  }
  private headDims: { w: number; h: number; d: number; front: number }

  findBone(name: string): THREE.Bone | undefined {
    return this.bones[name] ?? Object.values(this.bones).find(b => b.name.endsWith(name))
  }

  private buildCameraProp(): THREE.Group {
    const g = new THREE.Group()
    const black = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.45, metalness: 0.3 })
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 0.035), black)
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.02, 0.06, 16).rotateX(Math.PI / 2), black)
    lens.position.z = 0.04
    const glass = new THREE.Mesh(new THREE.CircleGeometry(0.016, 16), new THREE.MeshStandardMaterial({ color: 0x223344, roughness: 0.05, metalness: 0.6 }))
    glass.position.z = 0.071
    g.add(body, lens, glass)
    // Model units: the group is under a bone inside a model scaled by CHAR_SCALE.
    g.scale.setScalar(1 / CHAR_SCALE)
    return g
  }

  /** Apply an outfit: shader tints plus procedural hats, hair, packs and eyewear. */
  setOutfit(o: Outfit): void {
    this.outfit = { ...o }
    const tint = this.u.uTint.value as THREE.Color[]
    const on = this.u.uTintOn.value as number[]
    const skin = item('skin', o.skin).color ?? '#dcae88'
    ;(this.u.uSkin.value as THREE.Color).set(skin)
    const hair = item('hair', o.hair)
    ;(this.u.uHair.value as THREE.Color).set(hair.color ?? '#3a2a1e')
    const face = item('face', o.face).style
    this.u.uBeard.value = face === 'beard' ? 1 : face === 'stubble' ? 0.55 : face === 'goatee' ? 0.8 : 0
    tint[R.jacket].set(item('jacket', o.jacket).color ?? '#4a5a3a')
    tint[R.shirt].set(item('shirt', o.shirt).color ?? '#6a6a66')
    tint[R.trousers].set(item('trousers', o.trousers).color ?? '#a08a62')
    tint[R.shoes].set(item('shoes', o.shoes).color ?? '#5a3a22')
    const gl = item('gloves', o.gloves)
    tint[R.gloves].set(gl.style === 'none' ? skin : gl.color ?? '#26262a')
    const pack = item('backpack', o.backpack)
    tint[R.pack].set(pack.color ?? '#5a4a32')
    on[R.pack] = 1
    this.rebuildAttachments(o)
  }

  private rebuildAttachments(o: Outfit): void {
    for (const g of [this.headGroup, this.backGroup]) for (const c of [...g.children]) { g.remove(c); c.traverse(x => (x as THREE.Mesh).geometry?.dispose()) }
    const S = 1 / CHAR_SCALE
    const hd = this.headDims
    const cloth = (color: string, rough = 0.9) => new THREE.MeshStandardMaterial({ color, roughness: rough, map: fabric, metalness: 0 })
    const add = (g: THREE.Group, m: THREE.Mesh) => { m.castShadow = true; g.add(m) }
    // Attachment frame: origin at head base centre in model space (x forward, y up, z right/left).
    const hairStyle = item('hair', o.hair)
    const hairMat = new THREE.MeshStandardMaterial({ color: hairStyle.color, roughness: 0.65, metalness: 0.05 })
    const hat = item('hat', o.hat)
    this.u.uHairHidden.value = 0
    const top = hd.h
    if (hairStyle.style === 'crop') {
      const cap = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.42), hairMat)
      cap.scale.set(hd.d * 0.56, hd.h * 0.34, hd.w * 0.56)
      cap.position.set(-hd.d * 0.05, top * 0.68, 0)
      add(this.headGroup, cap)
    } else if (hairStyle.style === 'tied') {
      const bun = new THREE.Mesh(new THREE.SphereGeometry(hd.w * 0.2, 12, 10), hairMat)
      bun.position.set(-hd.d * 0.58, top * 0.6, 0)
      add(this.headGroup, bun)
    } else if (hairStyle.style === 'long') {
      const back = new THREE.Mesh(new THREE.CapsuleGeometry(hd.w * 0.36, hd.h * 0.6, 4, 12), hairMat)
      back.scale.set(0.55, 1, 1.1)
      back.position.set(-hd.d * 0.42, top * 0.32, 0)
      add(this.headGroup, back)
    }
    if (hat.style === 'cap') {
      const crown = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI * 0.5), cloth(hat.color!))
      crown.scale.set(hd.d * 0.6, hd.h * 0.3, hd.w * 0.6)
      crown.position.set(-hd.d * 0.03, top * 0.74, 0)
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(hd.w * 0.42, hd.w * 0.42, 0.004, 20, 1, false, -Math.PI / 2, Math.PI), cloth(hat.color!))
      brim.position.set(hd.d * 0.32, top * 0.75, 0)
      brim.rotation.z = -0.12
      add(this.headGroup, crown); add(this.headGroup, brim)
    } else if (hat.style === 'bush') {
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(hd.w * 0.46, hd.w * 0.56, hd.h * 0.3, 20), cloth(hat.color!))
      crown.position.set(-hd.d * 0.03, top * 0.86, 0)
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(hd.w * 1.0, hd.w * 1.0, 0.004, 28), cloth(hat.color!))
      brim.position.set(-hd.d * 0.03, top * 0.72, 0)
      const band = new THREE.Mesh(new THREE.CylinderGeometry(hd.w * 0.565, hd.w * 0.565, hd.h * 0.06, 20), cloth('#4a3a28'))
      band.position.set(-hd.d * 0.03, top * 0.76, 0)
      add(this.headGroup, crown); add(this.headGroup, brim); add(this.headGroup, band)
    } else if (hat.style === 'beanie') {
      const b = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), cloth(hat.color!, 1))
      b.scale.set(hd.d * 0.6, hd.h * 0.42, hd.w * 0.6)
      b.position.set(-hd.d * 0.04, top * 0.62, 0)
      const fold = new THREE.Mesh(new THREE.TorusGeometry(hd.w * 0.52, hd.h * 0.045, 8, 24).rotateX(Math.PI / 2), cloth(hat.color!, 1))
      fold.scale.set(hd.d / hd.w * 1.05, 1, 1.03)
      fold.position.set(-hd.d * 0.04, top * 0.64, 0)
      add(this.headGroup, b); add(this.headGroup, fold)
    } else if (hat.style === 'shemagh') {
      const wrap = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.62), cloth(hat.color!, 1))
      wrap.scale.set(hd.d * 0.64, hd.h * 0.5, hd.w * 0.64)
      wrap.position.set(-hd.d * 0.05, top * 0.55, 0)
      const tail = new THREE.Mesh(new THREE.BoxGeometry(hd.d * 0.2, hd.h * 0.7, hd.w * 0.7), cloth(hat.color!, 1))
      tail.position.set(-hd.d * 0.5, top * 0.25, 0)
      add(this.headGroup, wrap); add(this.headGroup, tail)
    }
    if (hat.style !== 'none' && hairStyle.style !== 'long' && hairStyle.style !== 'tied') this.u.uHairHidden.value = 0
    // Eyewear (aviators are part of the base model).
    const glasses = item('glasses', o.glasses).style
    if (glasses === 'wrap' || glasses === 'glacier') {
      const lensMat = new THREE.MeshStandardMaterial({ color: glasses === 'wrap' ? 0x2a3a52 : 0x111111, roughness: 0.08, metalness: 0.7 })
      const band = new THREE.Mesh(new THREE.CylinderGeometry(hd.w * 0.53, hd.w * 0.53, hd.h * (glasses === 'glacier' ? 0.13 : 0.09), 24, 1, true, -Math.PI * 0.42, Math.PI * 0.84), lensMat)
      band.scale.set(hd.d / hd.w, 1, 1)
      band.rotation.y = Math.PI / 2
      band.position.set(-hd.d * 0.02, top * 0.56, 0)
      band.material.side = THREE.DoubleSide
      add(this.headGroup, band)
    }
    // Backpacks (the daypack is baked into the base model).
    const pack = item('backpack', o.backpack)
    const packMat = cloth(pack.color ?? '#3a5a6a', 0.85)
    if (pack.style === 'trek') {
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.07 * S * 1.82, 0.16 * S * 1.82, 4, 12), packMat)
      body.scale.set(0.8, 1, 1.25)
      body.position.set(-0.06, 0.03, 0)
      const lid = new THREE.Mesh(new THREE.SphereGeometry(0.075, 12, 8), packMat)
      lid.scale.set(0.7, 0.45, 1.1)
      lid.position.set(-0.06, 0.16, 0)
      add(this.backGroup, body); add(this.backGroup, lid)
    } else if (pack.style === 'photo') {
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.2, 0.15), packMat)
      body.position.set(-0.045, 0.0, 0)
      const tri = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.24, 8), new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.4, metalness: 0.6 }))
      tri.position.set(-0.06, 0.02, 0.085)
      add(this.backGroup, body); add(this.backGroup, tri)
    } else if (pack.style === 'alpine') {
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.14, 4, 12), packMat)
      body.scale.set(0.85, 1, 1.15)
      body.position.set(-0.055, 0.02, 0)
      const mat = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.2, 14).rotateX(Math.PI / 2), cloth('#2f6a8a', 0.7))
      mat.position.set(-0.06, -0.12, 0)
      const axe = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.22, 0.012), new THREE.MeshStandardMaterial({ color: 0x777b80, metalness: 0.8, roughness: 0.3 }))
      axe.position.set(-0.1, 0.03, 0.03)
      add(this.backGroup, body); add(this.backGroup, mat); add(this.backGroup, axe)
    }
  }

  /** Locomotion blend parameters from the controller. */
  update(dt: number, s: { speed: number; sprint: boolean; grounded: boolean; air: number; turning: number; seated: boolean; photo: boolean; reach: boolean; interact: boolean; driving: boolean; landed: boolean }): void {
    const w = this.weights
    const target: Record<ClipName, number> = { idle: 0, walk: 0, run: 0, jump: 0, look_around: 0, jump_down: 0, sit: 0, turn: 0 }
    if (s.seated) target.sit = 1
    else if (!s.grounded && s.air > 0.08) target.jump = 1
    else {
      const sp = s.speed
      const walkW = clamp(sp / 1.6, 0, 1) * (1 - clamp((sp - 2.2) / 1.8, 0, 1))
      const runW = clamp((sp - 2.2) / 1.8, 0, 1)
      const turnW = sp < 0.3 ? clamp(Math.abs(s.turning) * 0.6, 0, 0.8) : 0
      target.walk = Math.max(walkW, turnW)
      target.run = runW
      const still = Math.max(0, 1 - target.walk - target.run)
      // After standing still for a while the explorer looks around.
      this.idleTime = sp < 0.05 && !s.photo ? this.idleTime + dt : 0
      if (this.idleTime > 7 && this.lookTimer <= 0) { this.lookTimer = 15; this.actions.look_around.time = 0 }
      if (this.idleTime < 0.1) this.lookTimer = 0
      if (this.lookTimer > 0) this.lookTimer -= dt
      const look = this.lookTimer > 0.6 && !s.photo ? 1 : 0
      target.look_around = still * look
      target.idle = still * (1 - look)
      this.actions.walk.timeScale = sp < 0.3 ? 0.75 : clamp(sp / 1.5, 0.6, 1.5)
      this.actions.run.timeScale = clamp(sp / 4.2, 0.8, 1.55)
    }
    if (target.jump > 0 && w.jump < 0.05) {
      this.actions.jump.reset()
      this.actions.jump.time = 0.45
      this.actions.jump.timeScale = 1.25
      this.actions.jump.play()
    }
    const rate = s.seated || w.sit > 0.5 ? 5 : target.jump ? 14 : 9
    let total = 0
    for (const k of Object.keys(w) as ClipName[]) {
      w[k] = damp(w[k], target[k], rate, dt)
      total += w[k]
    }
    for (const k of Object.keys(w) as ClipName[]) this.actions[k]?.setEffectiveWeight(w[k] / Math.max(total, 1e-3))
    this.mixer.update(dt)
    // Procedural layers.
    const p = this.pose
    p.photo = damp(p.photo, s.photo ? 1 : 0, 8, dt)
    p.reach = damp(p.reach, s.reach ? 1 : 0, 7, dt)
    p.interact = damp(p.interact, s.interact ? 1 : 0, 7, dt)
    p.drive = damp(p.drive, s.driving ? 1 : 0, 5, dt)
    p.land = s.landed ? 1 : damp(p.land, 0, 6, dt)
    this.cameraProp.visible = p.photo > 0.4
    this.applyPoses(s.speed, s.sprint)
  }

  private rotWorld(bone: THREE.Bone | undefined, axis: THREE.Vector3, angle: number): void {
    if (!bone || Math.abs(angle) < 1e-4) return
    bone.parent!.updateWorldMatrix(true, false)
    const pq = bone.parent!.getWorldQuaternion(new THREE.Quaternion())
    const a = axis.clone().applyQuaternion(pq.invert()).normalize()
    bone.quaternion.premultiply(new THREE.Quaternion().setFromAxisAngle(a, angle))
    bone.updateMatrixWorld(true)
  }

  private applyPoses(speed: number, sprint: boolean): void {
    const p = this.pose
    this.root.updateMatrixWorld(true)
    const q = this.root.getWorldQuaternion(new THREE.Quaternion())
    const right = new THREE.Vector3(-1, 0, 0).applyQuaternion(q)
    const up = new THREE.Vector3(0, 1, 0)
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(q)
    const b = (n: string) => this.findBone(n)
    // Sprint lean.
    if (sprint && speed > 4.5) this.rotWorld(b('Spine01'), right, 0.18)
    // Landing knee dip handled by controller root offset; small torso compress here.
    if (p.land > 0.01) this.rotWorld(b('Spine01'), right, 0.25 * p.land)
    // Photo: raise both arms so the camera is held at the eyes.
    if (p.photo > 0.01) {
      const k = p.photo
      this.rotWorld(b('R_Upperarm'), right, 1.15 * k)
      this.rotWorld(b('L_Upperarm'), right, 1.15 * k)
      this.rotWorld(b('R_Upperarm'), up, 0.55 * k)
      this.rotWorld(b('L_Upperarm'), up, -0.55 * k)
      this.rotWorld(b('R_Forearm'), right, 1.25 * k)
      this.rotWorld(b('L_Forearm'), right, 1.25 * k)
      this.rotWorld(b('Head'), right, -0.05 * k)
    }
    // Reach for the door handle (right hand, forward and slightly down).
    if (p.reach > 0.01) {
      this.rotWorld(b('R_Upperarm'), right, 1.0 * p.reach)
      this.rotWorld(b('R_Forearm'), right, 0.35 * p.reach)
      this.rotWorld(b('Spine02'), right, 0.12 * p.reach)
    }
    // Interact: lean in and reach low.
    if (p.interact > 0.01) {
      this.rotWorld(b('Spine01'), right, 0.35 * p.interact)
      this.rotWorld(b('R_Upperarm'), right, 0.9 * p.interact)
      this.rotWorld(b('R_Forearm'), right, 0.3 * p.interact)
    }
    // Driving: hands on the wheel.
    if (p.drive > 0.01) {
      this.rotWorld(b('R_Upperarm'), right, 0.85 * p.drive)
      this.rotWorld(b('L_Upperarm'), right, 0.85 * p.drive)
      this.rotWorld(b('R_Upperarm'), up, 0.25 * p.drive)
      this.rotWorld(b('L_Upperarm'), up, -0.25 * p.drive)
      this.rotWorld(b('R_Forearm'), right, 0.55 * p.drive)
      this.rotWorld(b('L_Forearm'), right, 0.55 * p.drive)
    }
    void fwd
  }

  /** World position of the eyes (for photo mode). */
  eyePosition(out: THREE.Vector3): THREE.Vector3 {
    const h = this.findBone('Head')
    if (!h) return out.copy(this.root.position).setY(this.root.position.y + 1.65)
    h.getWorldPosition(out)
    out.y += 0.08
    return out
  }

  dispose(): void {
    this.mixer.stopAllAction()
    this.root.removeFromParent()
  }
}
