// «ملعب قمم» — browsable three.js viewer of the Blender venue model (three r187, static, no CDN).
// Coordinates: glTF Y-up metres (views.json / lights.json are already in glTF space).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

const $ = s => document.querySelector(s);
const Q = new URLSearchParams(location.search);
const DEBUG = Q.has('debug');
const TOUCH = matchMedia('(pointer:coarse)').matches;
const PHONE = TOUCH && Math.min(screen.width, screen.height) < 820;
const ease = k => k < .5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
const lerp = (a, b, k) => a + (b - a) * k;
const D2R = Math.PI / 180;
if (TOUCH) document.body.classList.add('touch');
if (DEBUG) document.getElementById('dbg').hidden = false;

// byte sizes of the streamed files (used when the server sends no Content-Length)
const SIZE = { 'model/qimam.glb': 14185772, 'env/dusk_2k.hdr': 4555974, 'env/day_2k.hdr': 5451493 };

// ---------- look (tuned against site/renders) ----------
const LOOK = {
  dusk: { hdr: 'env/dusk_2k.hdr', rotY: -140, env: 0.5, bg: 0.5, exposure: 1.274, fog: 0x4a4256, fogD: 0.0016,
    shadow: { color: 0xc9d4ff, int: 0.35, dir: [0.25, 1, 0.18] }, flood: 1, pools: 1, emis: 1, hemi: 0.0 },
  day: { hdr: 'env/day_2k.hdr', rotY: 60, env: 1.0, bg: 1.0, exposure: 0.62, fog: 0xa9b7c6, fogD: 0.0011, clamp: 30,
    sun: { u: 0.595, elev: 48 }, shadow: { color: 0xfff3e2, int: 4.2 }, flood: 0, pools: 0, emis: 0, hemi: 0.0 },
};
const LUM = 1 / (4 * Math.PI);                    // Blender W → three candela (scene-linear match, see report)
const FLOOD_K = 1.0, POOL_K = 1.0;
// emissive strengths: Blender values bloom far too hard in a 8-bit browser frame → rescaled
const EMIS = { Flood_LED_Glass: 14, LED_Warm: 6, LED_Warm_Soft: 2.2, LED_Neutral: 4, Pendant_Globe: 5, Window_Lit: 1.4 };
const EMIS_DAY = { Window_Lit: 0.25 };
// alpha-test (masked) materials: BLEND in the GLB, but they are cut-outs
const MASKED = /shrub|leaves|fern|Chainlink|^Net_|calathea/i;
const NO_SHADOW_CAST = /^(Dry_Ground|Turf_Artificial|Asphalt|Porcelain_60x120|Road_Paint|Concrete|Soil|Mulch|Kerb|Deck_Wood|Porcelain_White|Glass_|Window_Lit|LED_|Flood_LED|Pendant)/;
const GROUND = /^(Dry_Ground|Turf_Artificial|Asphalt|Porcelain_60x120|Road_Paint|Concrete|Soil|Mulch|Kerb|Deck_Wood|Porcelain_White)$/;
const WALLS = /^(Plaster_|Boundary_Wall|Ribbed_Cladding|Door_Walnut|Oak_Slats|Glass_Clear|Glass_Office|Chainlink_Black_PVC|Kickboard|Cafe_Green_Tiles|Cafe_Green_Wall|Cream_Paint|Walnut_Frame|Window_Band|Charcoal_Cladding|Water_Tank|Menu_Board)/;

// his .blend renders with «AgX - Punchy» (+0.35 EV): three's AgX + the same CDL look (power 1.35, sat 1.4 in AgX log space)
{
  const k = 'color = agxDefaultContrastApprox( color );';
  const c = THREE.ShaderChunk.tonemapping_pars_fragment;
  if (c.includes(k)) THREE.ShaderChunk.tonemapping_pars_fragment = c.replace(k,
    'color = pow( color, vec3( 1.35 ) ); { float pl = dot( color, vec3( 0.2126, 0.7152, 0.0722 ) ); color = clamp( pl + 1.25 * ( color - pl ), 0.0, 1.0 ); } ' + k);
}

// ---------- renderer ----------
const canvas = $('#c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
const PR_MAX = Math.min(devicePixelRatio, PHONE ? 1.5 : 2);
let PR = PR_MAX;
renderer.setPixelRatio(PR);
renderer.toneMapping = THREE.AgXToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
renderer.info.autoReset = false;
const MAX_ANISO = renderer.capabilities.getMaxAnisotropy();

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x4a4256, 0.0016);
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.3, 3000);
const controls = new OrbitControls(camera, canvas);
Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, rotateSpeed: 0.5, zoomSpeed: 0.9, panSpeed: 0.9,
  screenSpacePanning: false, minDistance: 2, maxDistance: 250, maxPolarAngle: 88 * D2R, autoRotateSpeed: 0.45, zoomToCursor: true });

// post: MSAA HDR target → GTAO (desktop) → bloom (emissive only) → tone map + sRGB
const target = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, target);
const renderPass = new RenderPass(scene, camera);
composer.addPass(renderPass);
let gtao = null;
if (!PHONE && !Q.has('noao')) {
  gtao = new GTAOPass(scene, camera, 16, 16);
  gtao.updateGtaoMaterial({ radius: 1.1, distanceExponent: 1.6, thickness: 1.2, scale: 1.0, samples: 12, distanceFallOff: 1.0 });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
  gtao.blendIntensity = 0.9;
  composer.addPass(gtao);
}
const bloom = new UnrealBloomPass(new THREE.Vector2(16, 16), 0.45, 0.35, 3.0);   // threshold above the brightest dusk sky (~2.7)
composer.addPass(bloom);
composer.addPass(new OutputPass());
const noAO = [];      // cut-outs / glass / glows: kept out of GTAO's solid normal pass
if (gtao) {
  const ov = gtao._overrideVisibility.bind(gtao);
  gtao._overrideVisibility = () => { ov(); for (const o of noAO) if (o.visible) { o.visible = false; gtao._visibilityCache.push(o); } };
}

// ---------- lights ----------
const shadowLight = new THREE.DirectionalLight(0xffffff, 1);
shadowLight.castShadow = true;
const SM = PHONE ? 1024 : 2048;
shadowLight.shadow.mapSize.set(SM, SM);
shadowLight.shadow.bias = -0.0003; shadowLight.shadow.normalBias = 0.03; shadowLight.shadow.radius = 3; shadowLight.shadow.blurSamples = 12;
scene.add(shadowLight, shadowLight.target);
const shadowDir = new THREE.Vector3(0, 1, 0);
const floods = [];    // merged floodlight spots (dusk)

// ---------- state ----------
const S = { mode: 'orbit', tod: 'dusk', night: 1, ready: false, view: -1, interacted: false, q: PHONE ? 1 : 0 };
let VIEWS = [], LIGHTS = [];
const env = {};        // tod → { tex (equirect), pm (PMREM) }
const emissives = [];  // { m, dusk, day }
const ground = [], walls = [];
let model = null;
const poolU = { uPoolK: { value: 1 } };    // facade / lounge / parking light pools strength (0 by day)

// ---------- loading ----------
const prog = { have: {}, total: SIZE['model/qimam.glb'] + SIZE['env/dusk_2k.hdr'] };
function showProg() {
  const got = Object.values(prog.have).reduce((a, b) => a + b, 0);
  const k = Math.min(1, got / prog.total);
  $('#ldFill').style.width = (k * 100).toFixed(1) + '%';
  $('#ldMb').textContent = `${(got / 1e6).toFixed(1)} / ${(prog.total / 1e6).toFixed(1)} MB`;
  $('#ldTxt').textContent = k < 1 ? `جارٍ التحميل ${Math.round(k * 100)}٪` : 'تجهيز المشهد…';
}
async function fetchBuf(url, onBytes) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  if (!r.body || !r.body.getReader) { const b = await r.arrayBuffer(); onBytes(b.byteLength); return b; }
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onBytes(n); }
  const out = new Uint8Array(n); let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out.buffer;
}
const getJSON = url => fetch(url).then(r => { if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); });

// equirect HDR → half-float texture; very bright pixels (the day sun) clamped so the PMREM stays clean
const H_CLAMP = v => THREE.DataUtils.toHalfFloat(v);
function hdrTexture(buf, clampMax) {
  const d = new HDRLoader().parse(buf);
  if (clampMax) { const c = H_CLAMP(clampMax), a = d.data; for (let i = 0; i < a.length; i++) if ((a[i] & 0x7fff) > c) a[i] = c; }
  const t = new THREE.DataTexture(d.data, d.width, d.height, THREE.RGBAFormat, THREE.HalfFloatType);
  Object.assign(t, { colorSpace: THREE.LinearSRGBColorSpace, flipY: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    generateMipmaps: false, mapping: THREE.EquirectangularReflectionMapping, needsUpdate: true });
  return t;
}
const pmrem = new THREE.PMREMGenerator(renderer);
async function loadEnv(tod, onBytes) {
  if (env[tod]) return env[tod];
  const L = LOOK[tod];
  const buf = await fetchBuf(L.hdr, onBytes);
  const tex = hdrTexture(buf, L.clamp);
  env[tod] = { tex, pm: pmrem.fromEquirectangular(tex).texture };
  return env[tod];
}

// ---------- model prep ----------
function prepModel(root) {
  const seen = new Set();
  root.traverse(o => {
    if (!o.isMesh) return;
    const m = o.material, n = m.name || '';
    o.castShadow = !NO_SHADOW_CAST.test(n);
    o.receiveShadow = true;
    if (GROUND.test(n)) ground.push(o);
    if (WALLS.test(n)) walls.push(o);
    if (MASKED.test(n) || (/Glass_/.test(n))) noAO.push(o);
    if (/^(LED_|Flood_LED|Pendant)/.test(n)) noAO.push(o);
    if (seen.has(m)) return; seen.add(m);
    for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap'])
      if (m[k]) m[k].anisotropy = MAX_ANISO;
    if (/^(Chainlink|Net_)/.test(n) && m.map) {
      // thin wire masks: raw alpha → MSAA coverage (a faint even veil far away, crisp wires close up; alpha-test would leave dots)
      Object.assign(m, { transparent: false, alphaTest: 0, depthWrite: true, alphaToCoverage: true, side: THREE.DoubleSide });
      if (n === 'Net_White') m.opacity = 0.55;   // goal nets read as thin threads in Cycles; full-strength mask looked like a grid
    } else if (MASKED.test(n) && m.map) {
      Object.assign(m, { transparent: false, alphaTest: 0.5, depthWrite: true, alphaToCoverage: true, side: THREE.DoubleSide });
    } else if (/^Glass_/.test(n)) {
      Object.assign(m, { transparent: true, depthWrite: false, roughness: 0.03, metalness: 0.0, envMapIntensity: 2.2, side: THREE.DoubleSide });
      m.opacity = n === 'Glass_Office' ? 0.16 : 0.2;
    }
    if (n in EMIS) { emissives.push({ m, dusk: EMIS[n], day: EMIS_DAY[n] || 0 }); m.emissiveIntensity = EMIS[n]; m.toneMapped = true; }
    tuneMaterial(m, n);
    if (!m.transparent) addPools(m);
  });
  for (const o of noAO) o.castShadow = o.castShadow && MASKED.test(o.material.name) && !/^(Chainlink|Net_)/.test(o.material.name);
  // GLB: the Concrete slab (Sidewalk_N) sits 1 mm above Turf_Artificial under the whole pitch → lift the turf 3 cm
  root.traverse(o => { if (o.isMesh && o.material.name === 'Turf_Artificial') o.position.y += 0.03; });
}
// per-name nudges so the browser frame lands near the Cycles renders
function tuneMaterial(m, n) {
  if (n === 'Turf_Artificial') { m.roughness = 0.8; m.envMapIntensity = 1.0; }
  // under the canopy / pergola the sky is mostly hidden (no large-scale occlusion in the browser) → less sky light
  if (/^(Oak_Slats|Deck_Wood|modern_arm_chair|outdoor_table_chair|coffee_table|Porcelain_60x120|Door_Walnut)/.test(n)) m.envMapIntensity = 0.5;
  if (/^Plaster_|Cream_Paint|Boundary_Wall/.test(n)) { m.roughness = Math.max(m.roughness, 0.85); }
  if (n === 'Asphalt' || n === 'Dry_Ground') { m.roughness = Math.max(m.roughness, 0.9); }
  if (/^Net_|Chainlink/.test(n)) { m.envMapIntensity = 0.6; }
  if (n === 'Road_Paint') Object.assign(m, { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
  // leaves: Blender lights them through translucency (dark base colour + backlight) → lift the base colour instead
  if (/shrub|leaves|fern|calathea/i.test(n)) { m.userData.mipAlpha = true; m.customProgramCacheKey = () => 'mipAlpha'; }
  if (/shrub|leaves|fern|calathea/i.test(n)) { m.envMapIntensity = 0.8; m.roughness = Math.max(m.roughness, 0.7); m.color.multiplyScalar(2.0); }
  // tree leaf textures are near-black olive (sRGB ~30,35,5) lit by translucency in Cycles → brighter + a little self-light, thinner cut
  if (/^(island_tree|tree_small).*leaves/i.test(n)) {
    m.color.multiplyScalar(1.7); m.alphaTest = 0.35;
    if (m.map) { m.emissiveMap = m.map; m.emissive.setRGB(1, 1.1, 0.7); m.emissiveIntensity = 1.6; }
  }
}

// ---------- light pools: the facade sconces / soffit / lounge / parking spots as an analytic loop in the shader ----------
// (63+ small Blender spots — far too many real three.js lights; evaluated per pixel only inside each group's box)
const POOL_N = 80;
const poolP = [], poolD = [];
const poolGroups = [];   // vec4(minX, minZ, maxX, maxZ) per pool range, ranges as ivec2 via float vec2
function buildPools(lights) {
  const sel = lights.filter(l => l.type === 'SPOT' && l.watts < 1000 && l.watts >= 40);
  const groups = { facade: [], lounge: [], parking: [] };
  for (const l of sel) {
    const g = /^parking/.test(l.name) ? 'parking' : /^lounge/.test(l.name) ? 'lounge' : 'facade';
    groups[g].push(l);
  }
  const out = [];
  for (const [g, arr] of Object.entries(groups)) {
    if (!arr.length) continue;
    const start = poolP.length, R = g === 'parking' ? 26 : 9;
    let x0 = 1e9, z0 = 1e9, x1 = -1e9, z1 = -1e9;
    for (const l of arr) {
      if (poolP.length >= POOL_N) break;
      const half = (l.spot_deg || 60) * D2R / 2, blend = l.blend ?? 0.35;
      poolP.push(new THREE.Vector4(l.pos[0], l.pos[1], l.pos[2], Math.cos(half)));
      poolD.push(new THREE.Vector4(l.dir[0], l.dir[1], l.dir[2], l.watts * LUM * POOL_K));
      x0 = Math.min(x0, l.pos[0]); x1 = Math.max(x1, l.pos[0]); z0 = Math.min(z0, l.pos[2]); z1 = Math.max(z1, l.pos[2]);
      void blend;
    }
    out.push({ box: new THREE.Vector4(x0 - R, z0 - R, x1 + R, z1 + R), range: new THREE.Vector2(start, poolP.length) });
  }
  while (poolP.length < POOL_N) { poolP.push(new THREE.Vector4(0, -999, 0, 2)); poolD.push(new THREE.Vector4(0, -1, 0, 0)); }
  while (out.length < 3) out.push({ box: new THREE.Vector4(1, 1, -1, -1), range: new THREE.Vector2(0, 0) });
  poolGroups.push(...out.slice(0, 3));
  poolU.uPoolP = { value: poolP }; poolU.uPoolD = { value: poolD };
  poolU.uPoolBox = { value: poolGroups.map(g => g.box) }; poolU.uPoolRange = { value: poolGroups.map(g => g.range) };
  poolU.uPoolCol = { value: new THREE.Color(1.0, 0.66, 0.36) };
}
function addPools(m) {
  m.onBeforeCompile = sh => {
    Object.assign(sh.uniforms, poolU);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPoolW;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        { vec4 pw = vec4( transformed, 1.0 );
        #ifdef USE_INSTANCING
          pw = instanceMatrix * pw;
        #endif
          vPoolW = ( modelMatrix * pw ).xyz; }`);
    // leaf cards: alpha shrinks in the small mips → far trees went bare; scale alpha up with the mip level (Golus)
    if (m.userData.mipAlpha) sh.fragmentShader = sh.fragmentShader.replace('#include <alphatest_fragment>', `#ifdef USE_MAP
        { vec2 dx = dFdx( vMapUv * 1024.0 ), dy = dFdy( vMapUv * 1024.0 );
          diffuseColor.a *= 1.0 + 0.3 * max( 0.0, 0.5 * log2( max( dot( dx, dx ), dot( dy, dy ) ) ) ); }
        #endif
        #include <alphatest_fragment>`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vPoolW;
        uniform vec4 uPoolP[${POOL_N}]; uniform vec4 uPoolD[${POOL_N}]; uniform vec4 uPoolBox[3]; uniform vec2 uPoolRange[3];
        uniform float uPoolK; uniform vec3 uPoolCol;`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        if ( uPoolK > 0.001 ) {
          vec3 pn = inverseTransformDirection( normal, viewMatrix );
          vec3 irr = vec3( 0.0 );
          for ( int g = 0; g < 3; g ++ ) {
            vec4 b = uPoolBox[ g ];
            if ( vPoolW.x < b.x || vPoolW.z < b.y || vPoolW.x > b.z || vPoolW.z > b.w ) continue;
            int i0 = int( uPoolRange[ g ].x ), i1 = int( uPoolRange[ g ].y );
            for ( int i = 0; i < ${POOL_N}; i ++ ) {
              if ( i < i0 ) continue;
              if ( i >= i1 ) break;
              vec3 L = uPoolP[ i ].xyz - vPoolW;
              float d2 = max( dot( L, L ), 0.04 );
              vec3 l = L * inversesqrt( d2 );
              float cd = dot( - l, uPoolD[ i ].xyz );
              float co = uPoolP[ i ].w;
              float spot = smoothstep( co, mix( co, 1.0, 0.45 ), cd );
              irr += uPoolD[ i ].w * spot * max( dot( pn, l ), 0.0 ) / d2;
            }
          }
          reflectedLight.directDiffuse += irr * uPoolK * uPoolCol * BRDF_Lambert( diffuseColor.rgb );
        }`);
  };
  m.customProgramCacheKey = () => 'pools';
}

function buildFloods(lights) {
  const fl = lights.filter(l => l.type === 'SPOT' && l.watts >= 6000);
  // merge neighbours: one light per pole on desktop (8), one per field quarter on phones (4)
  const key = l => PHONE ? `${Math.sign(l.pos[0])}_${Math.sign(l.pos[2])}` : `${Math.round(l.pos[0])}_${Math.round(l.pos[2] / 4)}`;
  const groups = new Map();
  for (const l of fl) { const k = key(l); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l); }
  for (const arr of groups.values()) {
    const p = new THREE.Vector3(), d = new THREE.Vector3(); let w = 0;
    for (const l of arr) { p.add(new THREE.Vector3(...l.pos)); d.add(new THREE.Vector3(...l.dir)); w += l.watts; }
    p.divideScalar(arr.length); d.normalize();
    const s = new THREE.SpotLight(new THREE.Color(...arr[0].color), w * LUM * FLOOD_K, 0, Math.min(arr[0].spot_deg / 2, 80) * D2R, 1, 2);
    s.position.copy(p); s.target.position.copy(p).addScaledVector(d, 20);
    s.userData.max = s.intensity;
    floods.push(s); scene.add(s, s.target);
  }
}

// ---------- time of day ----------
let todAnim = null;
async function setTod(tod, instant) {
  if (tod === S.tod && !instant && env[tod]) return;
  const btn = document.querySelector(`#tod button[data-t="${tod}"]`);
  if (!env[tod]) { btn.classList.add('busy'); try { await loadEnv(tod, () => {}); } finally { btn.classList.remove('busy'); } }
  S.tod = tod;
  document.querySelectorAll('#tod button').forEach(b => b.classList.toggle('on', b.dataset.t === tod));
  const L = LOOK[tod], e = env[tod];
  scene.environment = e.pm; scene.background = e.tex;
  scene.environmentRotation.set(0, L.rotY * D2R, 0); scene.backgroundRotation.set(0, L.rotY * D2R, 0);
  scene.environmentIntensity = L.env; scene.backgroundIntensity = L.bg;
  scene.fog.color.set(L.fog); scene.fog.density = L.fogD;
  renderer.toneMappingExposure = L.exposure;
  if (L.sun) {
    // the sun as seen in the equirect (u, elevation) → world dir after the same Y rotation as the background
    const az = (L.sun.u - 0.5) * 2 * Math.PI, el = L.sun.elev * D2R;
    shadowDir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)).applyAxisAngle(new THREE.Vector3(0, 1, 0), L.rotY * D2R);
  } else shadowDir.set(...L.shadow.dir).normalize();
  shadowLight.color.set(L.shadow.color);
  todAnim = { from: S.night, to: tod === 'dusk' ? 1 : 0, s: performance.now(), shadow: L.shadow.int };
  if (instant) todAnim.s = -1e9;
  document.body.classList.toggle('day', tod === 'day');
}
function applyNight(k) {
  S.night = k;
  for (const f of floods) { f.intensity = f.userData.max * k; f.visible = k > 0.01; }
  for (const e of emissives) e.m.emissiveIntensity = lerp(e.day, e.dusk, k);
  poolU.uPoolK.value = k;
  bloom.strength = lerp(0.12, 0.45, k);
}

// ---------- camera flights / views ----------
let fly = null;
const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3();
const aspectNow = () => innerWidth / innerHeight;
function viewFov(v) {
  // ortho plan camera (07): the perspective fov that frames the same width from its height
  const h = v.ortho ? 2 * Math.atan(v.ortho_scale / 2 / Math.max(10, v.pos[1])) : v.hfov_deg * D2R;
  const f169 = 2 * Math.atan(Math.tan(h / 2) / (v.aspect || 16 / 9));
  const fKeep = 2 * Math.atan(Math.tan(h / 2) / aspectNow());   // narrow screens keep the horizontal framing
  return Math.min(Math.max(f169, fKeep), 74 * D2R) / D2R;
}
let shift = 0, shiftTo = 0;
function flyTo(pos, tgt, opts = {}) {
  const p0 = camera.position.clone();
  const t0 = S.mode === 'walk' || !controls.enabled ? camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(20).add(p0) : controls.target.clone();
  const dist = p0.distanceTo(pos);
  const dur = opts.dur ?? THREE.MathUtils.clamp(0.9 + dist / 90, 1.1, 2.6);
  fly = { p0, t0, p1: pos.clone(), t1: tgt.clone(), f0: camera.fov, f1: opts.fov ?? camera.fov, s0: shift, s1: opts.shift ?? 0,
    s: performance.now(), d: dur * 1000, lift: opts.lift ?? Math.min(35, dist * 0.15), then: opts.then };
  controls.enabled = false; controls.autoRotate = false;
}
function stepFly(now) {
  const k = Math.min(1, (now - fly.s) / fly.d), e = ease(k);
  camera.position.lerpVectors(fly.p0, fly.p1, e);
  camera.position.y += Math.sin(Math.PI * e) * fly.lift;
  camera.lookAt(tmpV.lerpVectors(fly.t0, fly.t1, e));
  camera.fov = lerp(fly.f0, fly.f1, e); shift = lerp(fly.s0, fly.s1, e);
  camera.updateProjectionMatrix(); applyShift();
  if (k >= 1) {
    const f = fly; fly = null;
    if (S.mode !== 'walk') { controls.target.copy(f.t1); controls.enabled = true; controls.update(); }
    f.then && f.then();
  }
}
function applyShift() {
  if (Math.abs(shift) < 1e-4) { if (camera.view && camera.view.enabled) camera.clearViewOffset(); return; }
  // Blender lens shift Y (fraction of the frame width) → off-axis view window
  camera.setViewOffset(innerWidth, innerHeight, 0, -shift * Math.max(innerWidth, innerHeight * 16 / 9) * Math.min(1, aspectNow() / (16 / 9)), innerWidth, innerHeight);
}
function viewPose(v) {
  const pos = new THREE.Vector3(...v.pos), tgt = new THREE.Vector3(...v.target);
  // looking down: orbit around the ground point on the view ray (views.json targets sit 20 m out, mid-air for aerials)
  if (v.dir[1] < -0.08) tgt.copy(pos).addScaledVector(new THREE.Vector3(...v.dir), Math.min(240, pos.y / -v.dir[1]));
  if (Math.abs(v.dir[1]) > 0.985) tgt.z -= 0.5;     // straight-down plan: keep OrbitControls' up axis defined
  return { pos, tgt };
}
function goView(i, instant) {
  const v = VIEWS[i]; if (!v) return;
  if (S.mode === 'walk') setMode('orbit', true);
  S.view = i;
  document.querySelectorAll('#viewList li').forEach((li, j) => li.classList.toggle('on', j === i));
  const { pos, tgt } = viewPose(v);
  showNow(v.title);
  if (instant) {
    camera.position.copy(pos); controls.target.copy(tgt); camera.lookAt(tgt);
    camera.fov = viewFov(v); shift = v.shift ? v.shift[1] : 0; camera.updateProjectionMatrix(); applyShift(); controls.update();
    return;
  }
  flyTo(pos, tgt, { fov: viewFov(v), shift: v.shift ? v.shift[1] : 0 });
}
let nowTimer = 0;
function showNow(t) {
  const el = $('#now'); el.innerHTML = '<b></b>'; el.firstChild.textContent = t; el.classList.add('show');
  clearTimeout(nowTimer); nowTimer = setTimeout(() => el.classList.remove('show'), 4000);
}

// ---------- modes ----------
const W = { yaw: 0, pitch: 0, keys: {}, joy: { x: 0, y: 0 }, footY: 0, lastRay: 0 };
const EYE = 1.65;
const down = new THREE.Vector3(0, -1, 0), ray = new THREE.Raycaster();
function groundAt(x, y, z) {
  ray.set(tmpV2.set(x, y, z), down); ray.far = 60; ray.near = 0;
  const h = ray.intersectObjects(ground, false)[0];
  return h ? h.point.y : null;
}
function setMode(m, quiet) {
  if (m === 'views') return toggleViews();
  if (m === 'gallery') return openGallery(Math.max(0, S.view));
  closeViews();
  if (m === S.mode && !quiet) return;
  const prev = S.mode; S.mode = m;
  document.body.classList.toggle('m-walk', m === 'walk');
  document.body.classList.toggle('m-orbit', m === 'orbit');
  tabsOn();
  if (m === 'walk') {
    controls.enabled = false; controls.autoRotate = false;
    camera.near = 0.08; camera.updateProjectionMatrix();
    let start = camera.position.clone(), look;
    const gy = groundAt(start.x, start.y + 0.5, start.z);
    if (camera.position.y > 4 || gy == null) {             // from the air: land on the pitch (view 06)
      const v = VIEWS.find(v => /داخل_الملعب/.test(v.id)) || VIEWS[0];
      start = new THREE.Vector3(...v.pos); look = new THREE.Vector3(...v.target);
    } else look = start.clone().add(camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize().multiplyScalar(20));
    const g = groundAt(start.x, start.y + 2, start.z) ?? 0;
    start.y = g + EYE; look.y = start.y;
    W.footY = g;
    flyTo(start, look, { fov: Math.max(camera.fov, PHONE && aspectNow() < 1 ? 70 : 58), shift: 0, dur: prev === 'walk' ? 0.8 : undefined, lift: 6, then: syncWalk });
    help();
  } else {
    camera.near = 0.3; camera.updateProjectionMatrix();
    if (prev === 'walk') {
      const look = camera.getWorldDirection(new THREE.Vector3());
      controls.target.copy(camera.position).addScaledVector(look, 12);
      controls.target.y = Math.max(0.5, controls.target.y);
      camera.lookAt(controls.target);
    }
    controls.enabled = true; controls.update();
    help();
  }
}
function syncWalk() {
  const e = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
  W.yaw = e.y; W.pitch = e.x;
}
function tabsOn() {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on',
    b.dataset.m === 'views' ? $('#views').classList.contains('open') : b.dataset.m === 'gallery' ? $('#gallery').classList.contains('open') : b.dataset.m === S.mode));
}
function toggleViews() { $('#views').classList.toggle('open'); tabsOn(); }
function closeViews() { $('#views').classList.remove('open'); tabsOn(); }

// walking: keys / joystick / drag-look, ground follow, simple collision against walls + fence
const hRay = new THREE.Raycaster();
function blocked(from, dir, dist) {
  for (const h of [0.45, 1.25]) {
    hRay.set(tmpV2.set(from.x, W.footY + h, from.z), dir); hRay.near = 0; hRay.far = dist + 0.35;
    const hit = hRay.intersectObjects(walls, false)[0];
    if (hit) return true;
  }
  return false;
}
function stepWalk(dt, now) {
  const k = W.keys, run = k.ShiftLeft || k.ShiftRight;
  const sp = (run ? 7 : 3.2) * dt;
  const f = (k.KeyW || k.ArrowUp ? 1 : 0) - (k.KeyS || k.ArrowDown ? 1 : 0) - W.joy.y;
  const r = (k.KeyD ? 1 : 0) - (k.KeyA ? 1 : 0) + W.joy.x;
  W.yaw += ((k.ArrowLeft || k.KeyQ ? 1 : 0) - (k.ArrowRight || k.KeyE ? 1 : 0)) * 1.7 * dt;
  if (f || r) {
    const sy = Math.sin(W.yaw), cy = Math.cos(W.yaw);
    const mv = new THREE.Vector3((-sy * f + cy * r) * sp, 0, (-cy * f - sy * r) * sp);
    const len = mv.length();
    if (len > 1e-5) {
      const p = camera.position;
      if (!blocked(p, mv.clone().normalize(), len)) p.add(mv);
      else {   // slide along the wall
        const ax = new THREE.Vector3(Math.sign(mv.x), 0, 0), az = new THREE.Vector3(0, 0, Math.sign(mv.z));
        if (Math.abs(mv.x) > 1e-4 && !blocked(p, ax, Math.abs(mv.x))) p.x += mv.x;
        else if (Math.abs(mv.z) > 1e-4 && !blocked(p, az, Math.abs(mv.z))) p.z += mv.z;
      }
      const R = 250; p.x = THREE.MathUtils.clamp(p.x, -R, R); p.z = THREE.MathUtils.clamp(p.z, -R, R);
      if (now - W.lastRay > 90) {
        W.lastRay = now;
        const g = groundAt(p.x, W.footY + 0.6, p.z);
        if (g != null && g < W.footY + 0.6) W.footY = g;
      }
    }
  }
  camera.position.y += (W.footY + EYE - camera.position.y) * Math.min(1, dt * 10);
  camera.rotation.set(W.pitch, W.yaw, 0, 'YXZ');
}

// ---------- help line ----------
const HELP = {
  orbit: TOUCH ? 'اسحب بإصبع للتدوير · بإصبعين للتقريب والتحريك' : 'اسحب للتدوير · العجلة للتقريب · الزر الأيمن للتحريك',
  walk: TOUCH ? 'عصا التحكم للمشي · اسحب للنظر · انقر مرتين للانتقال' : 'W A S D أو الأسهم للمشي · اسحب للنظر · انقر مرتين للانتقال',
};
const helpSeen = {};
let helpTimer = 0;
function help() {
  const el = $('#help'); el.textContent = HELP[S.mode] || '';
  el.classList.toggle('hide', !!helpSeen[S.mode]);
  clearTimeout(helpTimer);
}
function interacted() {
  if (!S.ready) return;
  controls.autoRotate = false; idleAt = performance.now();
  if (!helpSeen[S.mode]) { helpSeen[S.mode] = true; clearTimeout(helpTimer); helpTimer = setTimeout(() => $('#help').classList.add('hide'), 1200); }
}

// ---------- gallery ----------
let galI = 0;
const renderSrc = (v, thumb) => `renders/${thumb ? 'thumbs/' : ''}${encodeURIComponent(v.id)}.jpg`;
function openGallery(i) {
  closeViews();
  galI = (i + VIEWS.length) % VIEWS.length;
  const v = VIEWS[galI];
  $('#galImg').src = renderSrc(v);
  $('#galImg').alt = v.title;
  $('#galCap').textContent = `صورة واقعية · ${v.title}`;
  $('#galN').textContent = `${galI + 1} / ${VIEWS.length}`;
  $('#gallery').classList.add('open'); tabsOn();
  for (const d of [1, -1]) { const im = new Image(); im.src = renderSrc(VIEWS[(galI + d + VIEWS.length) % VIEWS.length]); }
}
function closeGallery() { $('#gallery').classList.remove('open'); tabsOn(); }

// ---------- input ----------
let idleAt = performance.now(), downAt = null, lastTap = 0;
const pick = new THREE.Raycaster(), ndc = new THREE.Vector2();
canvas.addEventListener('pointerdown', e => {
  interacted();
  if (fly && S.mode !== 'walk' && S.ready) { fly = null; controls.enabled = true; }
  downAt = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, t: performance.now(), id: e.pointerId };
  if (S.mode === 'walk') canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', e => {
  if (S.mode !== 'walk' || !downAt || fly || e.pointerId !== downAt.id) return;
  const s = TOUCH ? 0.006 : 0.0042;
  W.yaw += (e.clientX - downAt.lx) * s;
  W.pitch = THREE.MathUtils.clamp(W.pitch + (e.clientY - downAt.ly) * s, -1.25, 1.25);
  downAt.lx = e.clientX; downAt.ly = e.clientY;
});
canvas.addEventListener('pointerup', e => {
  if (!downAt) return;
  const tap = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 8 && performance.now() - downAt.t < 400;
  downAt = null;
  if (!tap || S.mode !== 'walk') return;
  const now = performance.now(), dbl = now - lastTap < 350; lastTap = now;
  if (dbl && !fly) walkToScreen(e.clientX, e.clientY);
});
canvas.addEventListener('dblclick', e => { if (S.mode === 'orbit') walkToScreen(e.clientX, e.clientY, true); });
function walkToScreen(x, y, fromOrbit) {
  ndc.set(x / innerWidth * 2 - 1, -(y / innerHeight) * 2 + 1);
  pick.setFromCamera(ndc, camera); pick.far = 400;
  const h = pick.intersectObjects(ground, false)[0];
  if (!h) return;
  if (fromOrbit) { setMode('walk', true); }
  const to = h.point.clone(); W.footY = h.point.y; to.y += EYE;
  const dir = h.point.clone().sub(camera.position).setY(0).normalize();
  flyTo(to, to.clone().addScaledVector(dir, 20), { dur: THREE.MathUtils.clamp(0.5 + h.distance / 45, 0.6, 2), lift: Math.min(4, h.distance * 0.05), then: syncWalk });
}
canvas.addEventListener('wheel', interacted, { passive: true });
addEventListener('keydown', e => {
  if ($('#gallery').classList.contains('open')) {
    if (e.code === 'Escape') closeGallery();
    if (e.code === 'ArrowLeft') openGallery(galI + 1);
    if (e.code === 'ArrowRight') openGallery(galI - 1);
    return;
  }
  if (e.code === 'Escape') closeViews();
  if (S.mode === 'walk') { W.keys[e.code] = true; if (/^(Arrow|Key[WASDQE])/.test(e.code)) { interacted(); e.preventDefault(); } }
});
addEventListener('keyup', e => { W.keys[e.code] = false; });
addEventListener('blur', () => { W.keys = {}; });

// joystick (touch, walk)
(() => {
  const joy = $('#joy'), knob = $('#joyKnob'); let id = null, cx = 0, cy = 0;
  joy.addEventListener('pointerdown', e => { id = e.pointerId; joy.setPointerCapture(id); const r = joy.getBoundingClientRect(); cx = r.left + r.width / 2; cy = r.top + r.height / 2; move(e); interacted(); });
  joy.addEventListener('pointermove', e => e.pointerId === id && move(e));
  const end = () => { id = null; W.joy.x = W.joy.y = 0; knob.style.transform = ''; };
  joy.addEventListener('pointerup', end); joy.addEventListener('pointercancel', end);
  function move(e) {
    let dx = e.clientX - cx, dy = e.clientY - cy; const r = Math.hypot(dx, dy), R = 40;
    if (r > R) { dx *= R / r; dy *= R / r; }
    knob.style.transform = `translate(${dx}px,${dy}px)`;
    W.joy.x = dx / R; W.joy.y = dy / R;
  }
})();

// gallery swipe (RTL: swipe right = next)
(() => {
  let x0 = null; const g = $('#gallery');
  g.addEventListener('pointerdown', e => { x0 = e.clientX; });
  g.addEventListener('pointerup', e => { if (x0 != null && Math.abs(e.clientX - x0) > 45) openGallery(galI + (e.clientX > x0 ? 1 : -1)); x0 = null; });
})();

// UI wiring
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => setMode(b.dataset.m));
document.querySelectorAll('#tod button').forEach(b => b.onclick = () => setTod(b.dataset.t).catch(err => console.warn(err)));
$('#views .x').onclick = closeViews;
$('#gallery .x').onclick = closeGallery;
$('.g-prev').onclick = () => openGallery(galI - 1);
$('.g-next').onclick = () => openGallery(galI + 1);
const fsOK = document.fullscreenEnabled || document.webkitFullscreenEnabled;
if (!fsOK) $('#fsBtn').hidden = true;
$('#fsBtn').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else (document.documentElement.requestFullscreen?.() || Promise.resolve()).catch(() => {});
};
document.addEventListener('fullscreenchange', () => { $('#fsBtn').textContent = document.fullscreenElement ? 'خروج من ملء الشاشة' : 'ملء الشاشة'; });

// ---------- quality ----------
function setQuality(q) {
  S.q = q;
  if (gtao) gtao.enabled = q < 1;
  renderer.shadowMap.enabled = q < 2; shadowLight.castShadow = q < 2;
  scene.traverse(o => { if (o.material && o.material.needsUpdate !== undefined && o.isMesh) o.material.needsUpdate = true; });
  PR = q >= 3 ? Math.min(1, PR_MAX) : PR_MAX;
  resize();
}
const perf = { t: [], lastDrop: 0 };
function watchPerf(dt, now) {
  if (!S.ready || document.hidden || fly) { perf.t.length = 0; return; }
  perf.t.push(dt); if (perf.t.length > 90) perf.t.shift();
  if (perf.t.length < 90 || now - perf.lastDrop < 2500 || S.q >= 3 || Q.has('q')) return;
  const avg = perf.t.reduce((a, b) => a + b, 0) / perf.t.length;
  if (avg > 0.033) { perf.lastDrop = now; perf.t.length = 0; setQuality(S.q + 1); }
}

// ---------- resize / loop ----------
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setPixelRatio(PR);
  renderer.setSize(w, h, false);
  composer.setPixelRatio(PR); composer.setSize(w, h);
  camera.aspect = w / h;
  if (S.view >= 0 && !fly && S.mode === 'orbit' && Math.abs(camera.fov - viewFov(VIEWS[S.view])) < 8) camera.fov = viewFov(VIEWS[S.view]);
  camera.updateProjectionMatrix(); applyShift();
}
addEventListener('resize', resize);

function placeShadow() {
  // tight ortho frustum around what the camera looks at, snapped to texels (no shimmer)
  const focus = S.mode === 'walk' || fly ? camera.getWorldDirection(tmpV).multiplyScalar(14).add(camera.position) : controls.target.clone();
  const dist = camera.position.distanceTo(focus);
  const half = THREE.MathUtils.clamp(dist * 0.9 + 12, 22, 95);
  const sc = shadowLight.shadow.camera;
  if (sc.right !== half) { Object.assign(sc, { left: -half, right: half, top: half, bottom: -half, near: 1, far: 400 }); sc.updateProjectionMatrix(); }
  const tex = (2 * half) / SM;
  focus.y = 0;
  // snap in light space
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), shadowDir);
  const qi = q.clone().invert();
  const ls = focus.clone().applyQuaternion(qi);
  ls.x = Math.round(ls.x / tex) * tex; ls.y = Math.round(ls.y / tex) * tex;
  focus.copy(ls.applyQuaternion(q));
  shadowLight.target.position.copy(focus);
  shadowLight.position.copy(focus).addScaledVector(shadowDir, 180);
}

let last = performance.now(), frames = 0, fpsT = performance.now(), fps = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  renderer.info.reset();
  if (todAnim) {
    const k = Math.min(1, (now - todAnim.s) / 1200), e = ease(k);
    applyNight(lerp(todAnim.from, todAnim.to, e));
    shadowLight.intensity = todAnim.shadow;
    if (k >= 1) todAnim = null;
  }
  if (fly) stepFly(now);
  else if (S.mode === 'walk') stepWalk(dt, now);
  else {
    if (!controls.autoRotate && S.ready && now - idleAt > 30000 && !$('#gallery').classList.contains('open')) controls.autoRotate = true;
    controls.update(dt);
    const t = controls.target, B = 160;
    t.x = THREE.MathUtils.clamp(t.x, -B, B); t.z = THREE.MathUtils.clamp(t.z, -B, B); t.y = THREE.MathUtils.clamp(t.y, -1, 30);
    if (camera.position.y < 0.6) camera.position.y = 0.6;
    // camera-following near plane: tighter depth range from the air (no z-fighting on paint / kerbs)
    const n = THREE.MathUtils.clamp(camera.position.distanceTo(t) * 0.008, 0.1, 1.5);
    if (Math.abs(camera.near - n) > 0.02) { camera.near = n; camera.updateProjectionMatrix(); }
  }
  placeShadow();
  if (!$('#gallery').classList.contains('open') || !S.ready) { renderer.shadowMap.needsUpdate = true; composer.render(dt); }   // shadows once per frame (GTAO's normal pass skips them)
  watchPerf(dt, now);
  frames++;
  if (now - fpsT > 500) {
    fps = frames * 1000 / (now - fpsT); frames = 0; fpsT = now;
    if (DEBUG) $('#dbg').textContent = `fps ${fps.toFixed(0)}  ${(1000 / Math.max(fps, 1)).toFixed(1)} ms\ncalls ${renderer.info.render.calls}  tris ${(renderer.info.render.triangles / 1e6).toFixed(2)} M\npr ${PR.toFixed(2)}  q ${S.q}  ${S.tod}  ${S.mode}`;
  }
}

// ---------- start ----------
(async () => {
  try {
    resize();
    showProg();
    const [views, lights] = await Promise.all([getJSON('model/views.json'), getJSON('model/lights.json')]);
    VIEWS = views.views || views; LIGHTS = lights;
    // view list
    $('#viewList').innerHTML = '';
    VIEWS.forEach((v, i) => {
      const li = document.createElement('li');
      li.innerHTML = `<img loading="lazy" alt=""><span class="k"></span><span class="t"></span>`;
      li.querySelector('img').src = renderSrc(v, true);
      li.querySelector('.k').textContent = String(i + 1).padStart(2, '0');
      li.querySelector('.t').textContent = v.title;
      li.onclick = () => { goView(i); if (innerWidth <= 760) closeViews(); interacted(); };
      $('#viewList').appendChild(li);
    });
    $('#views .n').textContent = `${VIEWS.length} لقطة`;
    buildPools(LIGHTS);
    buildFloods(LIGHTS);

    const gltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const [glbBuf] = await Promise.all([
      fetchBuf('model/qimam.glb', n => { prog.have.glb = n; showProg(); }),
      loadEnv('dusk', n => { prog.have.hdr = n; showProg(); }),
    ]);
    const gltf = await gltfLoader.parseAsync(glbBuf, 'model/');
    model = gltf.scene;
    prepModel(model);
    scene.add(model);
    await setTod('dusk', true);
    applyNight(1); shadowLight.intensity = LOOK.dusk.shadow.int; todAnim = null;

    // first pose: the aerial (04) from further out, then a slow cinematic push-in + orbit
    const ai = Math.max(0, VIEWS.findIndex(v => /^04_/.test(v.id)));
    const vq = Q.get('view');
    const startI = vq != null ? (/^\d+$/.test(vq) ? +vq - 1 : VIEWS.findIndex(v => v.id.startsWith(vq))) : ai;
    goView(startI >= 0 ? startI : ai, true);
    const { pos: ap, tgt: at } = viewPose(VIEWS[ai]);
    if (!Q.has('still') && vq == null) {
      camera.position.copy(at).add(ap.clone().sub(at).multiplyScalar(1.45)); camera.position.y += 25;
      camera.lookAt(at);
    }
    if (Q.has('q')) setQuality(+Q.get('q')); else if (S.q) setQuality(S.q);
    $('#ldTxt').textContent = 'تجهيز المشهد…';
    await renderer.compileAsync(scene, camera);
    if (Q.get('tod') === 'day') await setTod('day', true);
    requestAnimationFrame(frame);
    setTimeout(() => $('#loader').classList.add('done'), 300);
    S.ready = true;
    help();
    if (!Q.has('still') && vq == null) {
      flyTo(ap, at, { dur: 4.2, lift: 0, fov: camera.fov, shift: shift, then: () => { controls.autoRotate = true; } });
    }
    if (Q.get('mode') === 'walk') setMode('walk');
  } catch (err) {
    console.error(err);
    $('#loader').classList.add('err');
    $('#ldTxt').textContent = 'تعذّر تحميل النموذج — أعد تحميل الصفحة';
  }
})();

// test / debug hooks
window.APP = { THREE, composer, bloom, gtao, shadowLight, floods, poolU, S, VIEWS: () => VIEWS, goView, setMode, setTod, openGallery, closeGallery, toggleViews, camera, controls, renderer, scene,
  finishFly: () => { if (fly) fly.s = -1e9; }, setQuality, fps: () => fps, info: () => ({ calls: renderer.info.render.calls, tris: renderer.info.render.triangles }),
  walkKeys: (k, on) => { W.keys[k] = on; }, W };
