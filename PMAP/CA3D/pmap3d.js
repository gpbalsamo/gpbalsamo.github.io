// pmap3d.js: 3D CO2 viewer of the PMAP + IFS physics forecasts over California: terrain relief, close-up DEM, coast,
// aerial photos and OpenStreetMap buildings; near-surface CO2 and the column mean (XCO2) as anomalies from the domain
// mean of the moment, played continuously (frames every few minutes, interpolated linearly in time); wind trails at the
// lowest model level, fly-to, orbits, a video of the gases one after the other, and video recording. Provenance of the code: README.md.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TextGeometry } from "three/addons/geometries/TextGeometry.js";
import { FontLoader } from "three/addons/loaders/FontLoader.js";
import * as C from "./core.js";

const $ = (id) => document.getElementById(id);
const DATA = "data/", DEMDIR = "../../ANEMOI/CA3D/dem/", BLDDIR = "../../ANEMOI/CA3D/bld/"; // dem/ beside data/
let M, TOWNS, G, GR, N, CX, CZ, REG, terrainH, landT, COVER = null;
let RUNLOAD = null;  // the loading run (a promise), awaited by the video
let model, run, R = null, hour = 0, playing = false, playTimer = null, HMAX = 72;
const runCache = new Map(), terrCache = new Map();
const DEC = {};
const PRHI = 60, ZSHI = 6000; // display texture: hourly precipitation (sqrt) and snow level ranges
const PHONE = matchMedia("(max-width: 700px)").matches || (matchMedia("(pointer: coarse)").matches && innerHeight < 500);
let MODE = 1, RLEV = [], RW = 0, RH = 0; // landscape colour mode; humidity levels (hPa, ascending height), their grid
const OPAC = { 0: 0.85, 1: 0.85, 2: 0.7 };
// CO2 anomaly ranges of the colour scale (ppmv, +- the value at the ends); MEAN: domain means of the displayed time
let SAT = null;  // the CO2M overpass view: {h, cld, clear, m: cloud cover 0..255 per cell, sw: the strip or null}, or null
let OCO = null;  // the OCO-2 view: run.oco {h, from, to, cells: [[lat, lon, ppmv]]} + {mesh, pts, shift}, or null
// the gas shown: its fields at the lowest level (s) and in the column (x), decimals, colour ranges (+-, the second list for the column; def: defaults)
const GASES = {
  co2: { s: "co2", x: "xc", name: "CO2", unit: "ppmv", d: [1, 2], an: [[5, 10, 20, 40], [0.5, 1, 2, 4]], def: [20, 1] },
  ch4: { s: "ch4", x: "xch4", name: "CH4", long: "methane", unit: "ppbv", d: [0, 1], an: [[50, 100, 200, 500], [10, 20, 40, 80]], def: [100, 20] },
  co: { s: "co", x: "xco", name: "CO", long: "carbon monoxide", unit: "ppbv", d: [0, 1], an: [[25, 50, 100, 200], [5, 10, 20, 40]], def: [50, 10] },
  nox: { s: "nox", x: "xnox", name: "NOx", long: "nitrogen oxides, NO + NO2", unit: "ppbv", d: [1, 2], an: [[5, 10, 20, 50], [0.25, 0.5, 1, 2]], def: [10, 0.5] },
};
let GAS = "co2", GQ = GASES.co2, gasJob = 0;
const RANGE = Object.fromEntries(Object.entries(GASES).map(([g, q]) => [g, [...q.def]]));  // the range chosen for each gas
const AN = { co2: 20, xc: 1 }, MEAN = { co2: NaN, xc: NaN };  // of the gas shown
let co2F = null, xcF = null;
const isRh = (f) => /^[rhwc]\d+$/.test(f); // humidity, height, condensate or cloud fraction of a pressure level, on every RSUB-th cell

// ---------- geometry: cell index (fj rows from the north, fi columns from the west) <-> scene km ----------
const xOfI = (fi) => (fi - CX) * G.kx, zOfJ = (fj) => (fj - CZ) * G.kz;
const iOfX = (x) => x / G.kx + CX, jOfZ = (z) => z / G.kz + CZ;
const sceneOf = (lat, lon) => { const [fj, fi] = GR.index(lat, lon); return [xOfI(fi), zOfJ(fj)]; };
const latlonOf = (x, z) => GR.latlon(jOfZ(z), iOfX(x));
const exag = () => Number($("exag").value);

// terrain height (m) at scene (x, z) as the mesh draws it (linear on its triangles); NaN outside the region lattice
function terrainAt(x, z) {
  const fi = iOfX(x), fj = jOfZ(z);
  if (demLev >= 0) { const d = demAt(fi, fj); if (d === d) return d; }
  const a = (fi - REG.i0) / (REG.i1 - REG.i0) * (REG.nx - 1), b = (fj - REG.j0) / (REG.j1 - REG.j0) * (REG.ny - 1);
  if (!(a >= 0 && b >= 0 && a <= REG.nx - 1 && b <= REG.ny - 1)) return NaN;
  const i = Math.min(Math.floor(a), REG.nx - 2), j = Math.min(Math.floor(b), REG.ny - 2), U = a - i, V = b - j, n = REG.nx;
  const h = (k) => Math.max(0, terrainH[k]), k00 = j * n + i, h10 = h(k00 + 1), h01 = h(k00 + n);
  // the mesh's own triangles: (i,j) (i,j+1) (i+1,j) and (i+1,j) (i,j+1) (i+1,j+1), split along the (i+1,j)-(i,j+1) diagonal
  return U + V <= 1 ? h(k00) + U * (h10 - h(k00)) + V * (h01 - h(k00)) : h(k00 + n + 1) + (1 - U) * (h01 - h(k00 + n + 1)) + (1 - V) * (h10 - h(k00 + n + 1));
}
// model cell (j, i) of a scene point, or null outside the grid
function cellAt(x, z) {
  const i = Math.round(iOfX(x)), j = Math.round(jOfZ(z));
  return i >= 0 && j >= 0 && i < G.nx && j < G.ny ? [j, i] : null;
}

// ---------- three.js scene ----------
let renderer;
try { renderer = new THREE.WebGLRenderer({ antialias: true }); }
catch (e) {
  $("status").textContent = "This page needs WebGL2 (3D graphics), which this browser could not start: try another browser or enable hardware acceleration.";
  $("status").style.display = "block";
  throw e;
}
renderer.setPixelRatio(Math.min(devicePixelRatio, PHONE ? 1.25 : 2));
renderer.setSize(innerWidth, innerHeight);
$("scene").append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color("#0d1820");
scene.fog = new THREE.Fog(0x8c9eb3, 1e5, 2e5);  // buildings and landmarks (built-in materials); the terrain does its own haze
// sky: a gradient dome around the camera, the haze colour at the horizon to a deeper blue overhead, dark at night
const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
  uniforms: { uHaze: { value: new THREE.Color(0.55, 0.62, 0.70) }, uDay: { value: 1 } },
  vertexShader: `varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position = p.xyww; }`,
  fragmentShader: `varying vec3 vD; uniform vec3 uHaze; uniform float uDay;
  void main(){ float h = normalize(vD).y; vec3 top = mix(vec3(.03,.05,.09), vec3(.30,.48,.72), uDay);
    gl_FragColor = vec4(mix(uHaze, top, smoothstep(0.0, 0.45, h)) * (h < -0.02 ? 0.85 : 1.0), 1.0); }`,
}));
sky.scale.setScalar(1000); sky.renderOrder = -10; sky.frustumCulled = false;
scene.add(sky);
const camera = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 1, 60000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.47;
controls.screenSpacePanning = false;
controls.keys = { LEFT: "ArrowLeft", UP: "ArrowUp", RIGHT: "ArrowRight", BOTTOM: "ArrowDown" };
controls.listenToKeyEvents(window);
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
renderer.domElement.style.touchAction = "none";
let dragging = false;
controls.addEventListener("start", () => { dragging = true; });
controls.addEventListener("end", () => { dragging = false; lastMove = performance.now(); });
controls.addEventListener("change", () => { lastMove = performance.now(); });

let terrainGeo = null, terrainMesh = null, wxTex = null, wxData = null;
const LIGHT = new THREE.Vector3(-0.5, 0.75, -0.35).normalize();
function rampUniform(stops) {
  return { cols: stops.map((s) => new THREE.Vector3(...s[1])), vals: stops.map((s) => Math.log10(s[0])) };
}
const RU = rampUniform(C.RAIN), SU = rampUniform(C.SNOW);
const linUniform = (stops) => ({ cols: stops.map((s) => new THREE.Vector3(...s[1])), vals: stops.map((s) => s[0]) });
const TU = linUniform(C.TEMP), WU = linUniform(C.WSPD);

const terrainVS = `
attribute float land; attribute float dem;
varying vec2 vUv; varying float vH; varying float vLand; varying vec3 vN; varying vec2 vXZ; varying float vDem;
varying vec3 vW; varying float vDepth;
uniform float uScale;
void main(){
  vDem = dem; vUv = uv; vH = position.y / uScale * 1000.0; vLand = land; vN = normalize(normal); vXZ = position.xz;
  vW = position; vec4 mv = modelViewMatrix * vec4(position, 1.0); vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const terrainFS = `
precision highp float;
varying vec2 vUv; varying float vH; varying float vLand; varying vec3 vN; varying vec2 vXZ;
varying float vDem; uniform sampler2D uDemMask; uniform float uDemOn; uniform vec4 uDemK; uniform sampler2D uCoast; uniform vec4 uCoastK;
uniform float uDayLight; uniform float uSunUp; uniform sampler2D uShadow; uniform float uShadowOn; uniform vec4 uShadowBox; uniform float uCover;
uniform sampler2D uWx; uniform sampler2D uWx2; uniform vec3 uLight; uniform float uHaveWx;
varying vec3 vW; varying float vDepth; uniform vec3 uCam; uniform vec3 uFogC; uniform vec2 uFogD; uniform float uTime;
uniform sampler2D uOrtho; uniform vec4 uOrthoK; uniform sampler2D uLsTex; uniform float uLsOn;
uniform float uMode; uniform float uSat; uniform float uSatC; uniform vec4 uSw; uniform float uSwW; uniform float uOpac; uniform float uIso; uniform float uIsoStep; uniform vec2 uMs;
uniform vec3 uTemp[${C.TEMP.length}]; uniform float uTempV[${C.TEMP.length}];
uniform vec3 uWind[${C.WSPD.length}]; uniform float uWindV[${C.WSPD.length}];
uniform vec3 uRain[${C.RAIN.length}]; uniform float uRainV[${C.RAIN.length}];
uniform vec3 uSnow[${C.SNOW.length}]; uniform float uSnowV[${C.SNOW.length}];
vec3 hyps(float h){
  vec3 c0=vec3(.33,.43,.29), c1=vec3(.45,.51,.34), c2=vec3(.60,.58,.43), c3=vec3(.55,.47,.37), c4=vec3(.55,.53,.51), c5=vec3(.86,.87,.89);  // closer to the aerial photos' colours
  if(h<300.) return mix(c0,c1,clamp(h/300.,0.,1.));
  if(h<800.) return mix(c1,c2,(h-300.)/500.);
  if(h<1500.) return mix(c2,c3,(h-800.)/700.);
  if(h<2300.) return mix(c3,c4,(h-1500.)/800.);
  return mix(c4,c5,clamp((h-2300.)/600.,0.,1.));
}
vec3 rampRain(float lv){
  vec3 c=uRain[0];
  for(int i=1;i<${C.RAIN.length};i++){ c = lv>=uRainV[i-1] ? mix(uRain[i-1],uRain[i],clamp((lv-uRainV[i-1])/(uRainV[i]-uRainV[i-1]),0.,1.)) : c; }
  return c;
}
vec3 rampT(float v){
  vec3 c=uTemp[0];
  for(int i=1;i<${C.TEMP.length};i++){ c = v>=uTempV[i-1] ? mix(uTemp[i-1],uTemp[i],clamp((v-uTempV[i-1])/(uTempV[i]-uTempV[i-1]),0.,1.)) : c; }
  return c;
}
vec3 rampW(float v){
  vec3 c=uWind[0];
  for(int i=1;i<${C.WSPD.length};i++){ c = v>=uWindV[i-1] ? mix(uWind[i-1],uWind[i],clamp((v-uWindV[i-1])/(uWindV[i]-uWindV[i-1]),0.,1.)) : c; }
  return c;
}
vec3 rampD(float a){ // -1..1: blue, white, red (ColorBrewer RdBu)
  vec3 b2=vec3(.02,.19,.38), b1=vec3(.26,.58,.76), w=vec3(.97,.97,.97), r1=vec3(.84,.38,.30), r2=vec3(.40,.0,.12);
  if(a < -0.5) return mix(b2, b1, (a + 1.0) * 2.0);
  if(a < 0.0) return mix(b1, w, (a + 0.5) * 2.0);
  if(a < 0.5) return mix(w, r1, a * 2.0);
  return mix(r1, r2, (a - 0.5) * 2.0);
}
vec3 rampSnow(float lv){
  vec3 c=uSnow[0];
  for(int i=1;i<${C.SNOW.length};i++){ c = lv>=uSnowV[i-1] ? mix(uSnow[i-1],uSnow[i],clamp((lv-uSnowV[i-1])/(uSnowV[i]-uSnowV[i-1]),0.,1.)) : c; }
  return c;
}
void main(){
  // the base lattice gives way to the close-up tiles where they are loaded
  if(uDemOn > 0.5 && vDem < 0.5){
    // nearest lookups (linear filtering would cut into empty texels at inner corners); the hole is eroded by ~0.06 cell
    // towards tiles that are not shown, so that the base overlaps their outer edges instead of leaving a crack
    vec2 mc = (vUv * uDemK.xy - 0.5) / uDemK.zw, e = vec2(0.06) / uDemK.zw;
    if(texture2D(uDemMask, mc).r > 0.5 && texture2D(uDemMask, mc + vec2(e.x, 0.0)).r > 0.5 && texture2D(uDemMask, mc - vec2(e.x, 0.0)).r > 0.5
       && texture2D(uDemMask, mc + vec2(0.0, e.y)).r > 0.5 && texture2D(uDemMask, mc - vec2(0.0, e.y)).r > 0.5) discard;
  }
  // land or sea: the OpenStreetMap coastline masks near the view (coast3d.py), else the DEM's land at the vertices
  float lnd = vLand;
  if(uCoastK.w > 0.5){
    vec2 cc = (vUv * uDemK.xy - 0.5 - uCoastK.xy) / uCoastK.z;
    if(cc.x > 0.0 && cc.y > 0.0 && cc.x < 1.0 && cc.y < 1.0){ vec2 m = texture2D(uCoast, cc).rg; if(m.g > 0.99) lnd = m.r > 0.5 ? 1.0 : 0.0; }
  }
  vec3 n = normalize(vN);
  float diff = max(dot(n, uLight), 0.0);
  vec3 c = lnd < 0.5 ? vec3(.10,.23,.32) : hyps(uLsOn > 0.5 ? min(vH, 2300.0) : vH);  // with lying snow: no fixed white caps
  float shade = lnd < 0.5 ? 0.75 + 0.25 * diff : 0.32 + 0.78 * diff;
  vec3 V = normalize(uCam - vW);
  if(lnd > 0.5 && uOrthoK.w > 0.5){ // aerial imagery (ortho3d.py, NAIP) near the view; black = no image; faded at the window edge
    vec2 oc = (vUv * uDemK.xy - 0.5 - uOrthoK.xy) / uOrthoK.z;
    if(oc.x > 0.0 && oc.y > 0.0 && oc.x < 1.0 && oc.y < 1.0){
      vec3 o = texture2D(uOrtho, oc).rgb;
      float e = smoothstep(0.0, 0.12, min(min(oc.x, oc.y), min(1.0 - oc.x, 1.0 - oc.y))) * step(0.012, max(o.r, max(o.g, o.b)));
      c = mix(c, o * 1.06, e); shade = mix(shade, 0.70 + 0.40 * diff, e);  // the photo has its own shadows: softer shading
    }
  }
  if(lnd > 0.5 && uLsOn > 0.5 && (uMode < 0.5 || uMode > 2.5)){ // lying snow (cloudsnow3d.py): the model snow, or a snowline on the fine terrain
    vec4 s = texture2D(uLsTex, vUv);
    float wm = s.r, v = s.b, white = wm;
    if(v > 0.02){
      float sl = s.g / v * 6000.0, loc = clamp(s.a / v, 0.0, 1.0);
      float wl = smoothstep(sl - 150.0, sl + 150.0, vH);
      white = mix(wm, mix(max(wm, 0.9 * wl), wl, loc), smoothstep(0.3, 0.7, v));  // local: the snowline decides; borrowed: only adds
    }
    float slope = 1.0 - smoothstep(0.55, 0.8, 1.0 - n.y);  // steep rock holds less snow
    c = mix(c, vec3(.94,.96,.99), clamp(white * (0.35 + 0.65 * slope), 0.0, 1.0) * 0.92);
  }
  float glint = 0.0;
  if(lnd < 0.5){ // water: small moving ripples, sun glint, brighter towards the horizon (Fresnel)
    vec2 q = vXZ * 60.0; float t = uTime * 0.6, fw = clamp(1.0 - fwidth(q.x) * 0.6, 0.0, 1.0);
    vec3 wn = normalize(vec3(fw * 0.06 * (sin(q.x * 1.7 + t) + sin(q.y * 2.3 - 1.3 * t) * 0.6), 1.0, fw * 0.06 * (cos(q.y * 1.9 + t) + cos(q.x * 2.9 + 0.7 * t) * 0.6)));
    glint = pow(max(dot(reflect(-uLight, wn), V), 0.0), 120.0) * 0.9 * uSunUp;
    c = mix(c, vec3(.47,.58,.66), pow(1.0 - max(V.y, 0.0), 4.0) * 0.6);
  }
  if(uHaveWx > 0.5){
    vec4 w = texture2D(uWx, vUv), w2 = texture2D(uWx2, vUv);
    if(uMode < 1.5){ // CO2 anomaly: near the surface (R) or the column mean (G); A = inside PMAP's domain
      float a = clamp((uMode < 0.5 ? w.r : w.g) * 2.0 - 1.0, -1.0, 1.0);
      float sd = uSwW > 0.0 ? abs(dot(vXZ - uSw.xy, uSw.zw)) - uSwW : -1.0;  // km outside the CO2M strip (< 0: inside)
      float inS = 1.0 - smoothstep(-0.5, 0.5, sd);
      c = mix(c, rampD(a), inS * w.a * uOpac * (0.25 + 0.75 * smoothstep(0.0, 0.4, abs(a)))) * (lnd < 0.5 ? 0.9 : 1.0);
      shade = lnd < 0.5 ? 0.8 + 0.2 * diff : 0.55 + 0.5 * diff;
      if(uSat > 0.5){ // CO2M overpass: cloudy pixels (cloud cover in B) are not measured
        float cl = smoothstep(uSatC - 0.02, uSatC + 0.02, w.b) * w.a * inS;
        c = mix(c, vec3(.88,.90,.93), 0.94 * cl); shade = mix(shade, 0.8 + 0.2 * diff, cl);
        c *= mix(0.42, 1.0, inS);
        if(uSwW > 0.0) c = mix(c, vec3(1.0, .82, .35), (1.0 - smoothstep(0.8, 1.8, abs(sd))) * 0.9);  // the edges of the strip
      }
    } else if(uMode < 2.5){
      c = mix(c, rampW(w2.g * 180.0), uOpac) * (lnd < 0.5 ? 0.8 : 1.0); shade = lnd < 0.5 ? 0.8 + 0.2 * diff : 0.5 + 0.6 * diff;
    }
    if(uCover > 0.5){ // fallback without volumetric clouds: total cloud cover as a white veil
      c = mix(c, vec3(.93,.95,.97), smoothstep(.15, 1., w2.a) * .5);
    }
    if(uIso > 0.5){
      float msl = mix(uMs.x, uMs.y, w2.b), q = msl / uIsoStep, fw = max(fwidth(q), 1e-4);
      float d = abs(fract(q + 0.5) - 0.5) / fw, line = (1.0 - smoothstep(0.6, 1.7, d)) * (1.0 - smoothstep(1500.0, 2600.0, vH));
      vec3 ic = (uMode > 0.5 && uMode < 2.5) ? vec3(0.08, 0.1, 0.13) : vec3(0.97);
      c = mix(c, ic / max(shade, 0.3), 0.85 * line);
    }
  }
  if(uShadowOn > 0.5){ // cloud shadows on the terrain (sunlight transmitted through the cloud volume)
    float T = texture2D(uShadow, (vXZ - uShadowBox.xy) / (uShadowBox.zw - uShadowBox.xy)).r;
    shade = mix(shade, shade * (0.45 + 0.55 * T), uSunUp);
  }
  vec3 col = (c * shade + glint) * uDayLight;
  float fog = clamp((vDepth - uFogD.x) / max(uFogD.y - uFogD.x, 1e-3), 0.0, 1.0);  // aerial haze with distance
  col = mix(col, uFogC, fog * fog * 0.85);
  gl_FragColor = vec4(col, 1.0);
}`;

let wx2Tex = null, wx2Data = null, lsTex = null, lsData = null;
function makeWxTexture() {
  // lying snow: R model snow whitening (20 mm w.e. = full), G snowline (0..6000 m) times B its weight (1 where there is
  // one, so that linear filtering blends only real snowlines), A local (1) or borrowed (0) times B
  lsData = new Uint8Array(G.nx * G.ny * 4);
  lsTex = new THREE.DataTexture(lsData, G.nx, G.ny, THREE.RGBAFormat, THREE.UnsignedByteType);
  lsTex.magFilter = lsTex.minFilter = THREE.LinearFilter;
  lsTex.needsUpdate = true;
  wxData = new Uint8Array(G.nx * G.ny * 4);
  wxTex = new THREE.DataTexture(wxData, G.nx, G.ny, THREE.RGBAFormat, THREE.UnsignedByteType);
  wxTex.magFilter = wxTex.minFilter = THREE.LinearFilter;
  wxTex.needsUpdate = true;
  // second display texture: R 2 m temperature (240..320 K), G 10 m wind speed (0..50 m/s), B MSLP (uMs range)
  wx2Data = new Uint8Array(G.nx * G.ny * 4);
  wx2Tex = new THREE.DataTexture(wx2Data, G.nx, G.ny, THREE.RGBAFormat, THREE.UnsignedByteType);
  wx2Tex.magFilter = wx2Tex.minFilter = THREE.LinearFilter;
  wx2Tex.needsUpdate = true;
}

function makeTerrain() {
  if (terrainMesh) { scene.remove(terrainMesh); terrainGeo.dispose(); terrainMesh.material.dispose(); }
  const nx = REG.nx, ny = REG.ny, n = nx * ny;
  terrainGeo = new THREE.BufferGeometry();
  const pos = new Float32Array(n * 3), uv = new Float32Array(n * 2), idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
  let q = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, fi = REG.i0 + i / (nx - 1) * (REG.i1 - REG.i0), fj = REG.j0 + j / (ny - 1) * (REG.j1 - REG.j0);
    pos[3 * k] = xOfI(fi);
    pos[3 * k + 2] = zOfJ(fj);
    uv[2 * k] = (fi + 0.5) / G.nx;
    uv[2 * k + 1] = (fj + 0.5) / G.ny;
    if (i < nx - 1 && j < ny - 1) { idx[q++] = k; idx[q++] = k + nx; idx[q++] = k + 1; idx[q++] = k + 1; idx[q++] = k + nx; idx[q++] = k + nx + 1; }
  }
  terrainGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  terrainGeo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  terrainGeo.setAttribute("land", new THREE.BufferAttribute(landT, 1));
  terrainGeo.setAttribute("dem", new THREE.BufferAttribute(new Float32Array(n), 1));
  terrainGeo.setIndex(new THREE.BufferAttribute(idx, 1));
  const mat = new THREE.ShaderMaterial({
    vertexShader: terrainVS, fragmentShader: terrainFS,
    uniforms: {
      uWx: { value: wxTex }, uWx2: { value: wx2Tex }, uLight: { value: LIGHT }, uHaveWx: { value: R ? 1 : 0 }, uScale: { value: 1 },
      uRain: { value: RU.cols }, uRainV: { value: RU.vals }, uSnow: { value: SU.cols }, uSnowV: { value: SU.vals },
      uTemp: { value: TU.cols }, uTempV: { value: TU.vals }, uWind: { value: WU.cols }, uWindV: { value: WU.vals },
      uDayLight: { value: 1 }, uSunUp: { value: 1 }, uShadow: { value: null }, uShadowOn: { value: 0 }, uShadowBox: { value: new THREE.Vector4(0, 0, 1, 1) }, uCover: { value: 0 },
      uDemMask: { value: demMaskTex }, uDemOn: { value: 0 }, uDemK: { value: new THREE.Vector4(G.nx, G.ny, 1, 1) },
      uCoast: { value: coastTex }, uCoastK: { value: new THREE.Vector4(0, 0, 1, 0) },
      uOrtho: { value: orthoTex }, uOrthoK: { value: new THREE.Vector4(0, 0, 1, 0) }, uLsTex: { value: lsTex }, uLsOn: { value: 0 },
      uCam: { value: new THREE.Vector3() }, uFogC: { value: new THREE.Color(0.55, 0.62, 0.70) }, uFogD: { value: new THREE.Vector2(1e5, 2e5) }, uTime: { value: 0 },
      uMode: { value: MODE }, uSat: { value: SAT ? 1 : 0 }, uSatC: { value: SAT ? SAT.cld : 0.05 }, uSw: { value: new THREE.Vector4(...(SAT && SAT.sw ? SAT.sw.v : [0, 0, 1, 0])) }, uSwW: { value: SAT && SAT.sw ? SWATH / 2 : 0 }, uOpac: { value: OPAC[MODE] ?? 1 }, uIso: { value: 0 }, uIsoStep: { value: 4 }, uMs: { value: new THREE.Vector2(980, 1040) },
    },
  });
  mat.extensions = { derivatives: true };
  mat.uniforms.uLight.value = LIGHT.clone();
  terrainMesh = new THREE.Mesh(terrainGeo, mat);
  scene.add(terrainMesh);
  for (const t of demTiles.values()) if (t.mesh) t.mesh.material = mat;
  demKey = "";
  setHeights();
  if (R) { applyIso(); showHour(); }
}

let lastE = null;
function setHeights() {
  const p = terrainGeo.attributes.position.array, e = exag();
  // the view follows the new height scale (the look-at point and the camera keep their place above the ground)
  if (lastE && lastE !== e && camera) { const r = e / lastE, h0 = camera.position.y - controls.target.y; controls.target.y *= r; camera.position.y = controls.target.y + h0; }
  lastE = e;
  for (let k = 0; k < terrainH.length; k++) p[3 * k + 1] = Math.max(0, terrainH[k]) / 1000 * e; // sea ~0 m, lakes at their height
  terrainGeo.attributes.position.needsUpdate = true;
  terrainGeo.computeVertexNormals();
  terrainGeo.computeBoundingSphere();
  terrainMesh.material.uniforms.uScale.value = e;
  for (const t of demTiles.values()) if (t.mesh) demHeights(t, e);
  if (bldMat) bldMat.userData.uExag.value = e; // also before any building tile is loaded (zoomed out)
  for (const L of LMK) lmkHeights(L, e);
  $("exagV").textContent = e + "×";
  for (const q of particles || []) q.hist.length = 0;
  placeMarker(); ocoMesh();
  if (typeof updateCloudBox === "function") updateCloudBox();
}

// ---------- close-up terrain (Copernicus DEM GLO-90): tiles around the look-at point, two levels of detail ----------
// dem3d.py cuts the DEM into square tiles of the grid's cell-index space (level 0: 32 cells, ~415 m vertices; level 1:
// 8 cells, ~105 m). When the camera comes close, the tiles of the level that suits the distance are loaded around the
// point it looks at and drawn with the terrain's own material; the base lattice is masked out under them (a texture of
// 8-cell texels), so the weather, light and cloud shadows carry over unchanged.
let DEM = null, demLev = -1, demKey = "", demClock = 0, demMaskTex = null, demMaskData = null, demMx = 1, demMy = 1, demLoading = 0;
const demTiles = new Map(), demIdx = [];
async function loadDemMeta() {
  try { const r = await fetch(DEMDIR + "dem.json"); DEM = r.ok ? await r.json() : null; } catch (e) { DEM = null; }
  $("demRow").hidden = !DEM;
  if (!DEM) return;
  DEM.sets = DEM.levels.map((L) => new Set(L.tiles.map((t) => t[0] + "_" + t[1])));
  const Tm = Math.min(...DEM.levels.map((L) => L.T));
  DEM.Tm = Tm; demMx = Math.ceil((G.nx - 1) / Tm); demMy = Math.ceil((G.ny - 1) / Tm);
  demMaskData = new Uint8Array(demMx * demMy);
  demMaskTex = new THREE.DataTexture(demMaskData, demMx, demMy, THREE.RedFormat, THREE.UnsignedByteType);
  demMaskTex.minFilter = demMaskTex.magFilter = THREE.NearestFilter; demMaskTex.unpackAlignment = 1; demMaskTex.needsUpdate = true;
  if (terrainMesh) { const u = terrainMesh.material.uniforms; u.uDemMask.value = demMaskTex; u.uDemK.value.set(G.nx, G.ny, Tm * demMx, Tm * demMy); }
}
function demIndex(S) {
  if (demIdx[S]) return demIdx[S];
  const idx = new Uint32Array((S - 1) * (S - 1) * 6);
  let q = 0;
  for (let j = 0; j < S - 1; j++) for (let i = 0; i < S - 1; i++) { const k = j * S + i; idx[q++] = k; idx[q++] = k + S; idx[q++] = k + 1; idx[q++] = k + 1; idx[q++] = k + S; idx[q++] = k + S + 1; }
  return (demIdx[S] = new THREE.BufferAttribute(idx, 1));
}
function demHeights(t, e) {
  const p = t.mesh.geometry.attributes.position.array;
  for (let k = 0; k < t.h.length; k++) p[3 * k + 1] = Math.max(0, t.h[k]) / 1000 * e;
  t.mesh.geometry.attributes.position.needsUpdate = true;
  t.mesh.geometry.computeVertexNormals();
}
async function loadDemTile(lev, tj, ti) {
  const key = `${lev}/${tj}_${ti}`, L = DEM.levels[lev], S = L.S, T = L.T;
  const t = { lev, tj, ti, mesh: null, h: null, used: performance.now() };
  demTiles.set(key, t);
  demLoading++;
  try {
    const im = await loadPixels(`${DEMDIR}${lev}/${tj}_${ti}.png`);
    const n = S * S, h = new Float32Array(n), land = new Float32Array(n), pos = new Float32Array(n * 3), uv = new Float32Array(n * 2);
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const k = j * S + i, fi = ti * T + i / (S - 1) * T, fj = tj * T + j / (S - 1) * T;
      h[k] = im.rgba[4 * k] * 256 + im.rgba[4 * k + 1] - DEM.offset;
      land[k] = im.rgba[4 * k + 2] > 127 ? 1 : 0;
      pos[3 * k] = xOfI(fi); pos[3 * k + 2] = zOfJ(fj);
      uv[2 * k] = (fi + 0.5) / G.nx; uv[2 * k + 1] = (fj + 0.5) / G.ny;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setAttribute("land", new THREE.BufferAttribute(land, 1));
    g.setAttribute("dem", new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
    g.setIndex(demIndex(S));
    t.h = h;
    t.mesh = new THREE.Mesh(g, terrainMesh.material);
    t.mesh.visible = false;
    t.mesh.frustumCulled = false; // few meshes; heights change with the exaggeration
    demHeights(t, exag());
    if (demTiles.get(key) === t) scene.add(t.mesh); else g.dispose();
  } catch (e) { t.failed = true; }
  demLoading--;
  demKey = "";
}
// ---------- sharp coastline (OpenStreetMap land polygons, coast3d.py): masks of ~40 m pixels on the finest close-up
// tiles, gathered around the look-at point into one texture (R land 0..255, anti-aliased; G 255 where known) that the
// terrain shader reads per pixel; elsewhere the land of the DEM at the vertices ----------
// Inland water (lakes3d.py: OSM lakes, reservoirs, river areas, same tiles) is taken out of the land when "Lakes" is on.
let COAST = null, coastTex = null, coastData = null, coastKey = "", coastClock = 0, LAKE = null;
const COAST_W = 6, coastPng = new Map(), lakePng = new Map();
const lakesOn = () => !!LAKE && (!$("lakes") || $("lakes").checked);
async function loadCoastMeta() {
  COAST = null;  // dem.json says whether this page has coast masks (coast3d.py)
  if (DEM && DEM.coast) try { const r = await fetch(DEMDIR + "coast/index.json"); COAST = r.ok ? await r.json() : null; } catch (e) { COAST = null; }
  LAKE = null;
  if (COAST && DEM.lakes) try { const r = await fetch(DEMDIR + "lakes/index.json"); LAKE = r.ok ? await r.json() : null; } catch (e) { LAKE = null; }
  if (LAKE && (LAKE.T !== COAST.T || LAKE.M !== COAST.M)) LAKE = null;
  if ($("lakeRow")) $("lakeRow").hidden = !LAKE;
  const n = COAST ? COAST_W * COAST.M : 1;
  coastData = new Uint8Array(n * n * 2);
  coastTex = new THREE.DataTexture(coastData, n, n, THREE.RGFormat, THREE.UnsignedByteType);
  coastTex.minFilter = coastTex.magFilter = THREE.LinearFilter; coastTex.unpackAlignment = 1; coastTex.needsUpdate = true;
  if (terrainMesh) terrainMesh.material.uniforms.uCoast.value = coastTex;
}
function coastFill(c0, r0) {  // the W x W tiles from tile column c0, row r0
  const M = COAST.M, n = COAST_W * M;
  coastData.fill(0);
  for (let b = 0; b < COAST_W; b++) for (let a = 0; a < COAST_W; a++) {
    const tj = r0 + b, ti = c0 + a;
    if (tj < 0 || ti < 0 || tj >= COAST.ntj || ti >= COAST.nti) continue;
    const st = COAST.status[tj * COAST.nti + ti];
    let px = null;
    if (st === "2") { px = coastPng.get(tj + "_" + ti); if (!px) continue; } else if (st !== "0" && st !== "1") continue;
    const ls = lakesOn() ? LAKE.status[tj * LAKE.nti + ti] : "0", lp = ls === "2" ? lakePng.get(tj + "_" + ti) : null;
    const lw = ls === "1" ? 255 : 0;  // water everywhere in the tile, or none (or its mask not loaded yet)
    for (let r = 0; r < M; r++) {
      let o = 2 * ((b * M + r) * n + a * M);
      for (let c = 0; c < M; c++, o += 2) {
        const land = px ? px[4 * (r * M + c)] : st === "1" ? 255 : 0, w = lp ? lp[4 * (r * M + c)] : lw;
        coastData[o] = Math.min(land, 255 - w); coastData[o + 1] = 255;
      }
    }
  }
  coastTex.needsUpdate = true;
}
function updateCoast(now) {
  if (!COAST || !terrainMesh || now - coastClock < 300) return;
  coastClock = now;
  const u = terrainMesh.material.uniforms, T = COAST.T;
  const on = DEM && $("dem").checked && camera.position.distanceTo(controls.target) < 3.0 * DEM.levels[0].T * G.kx;
  if (!on) { u.uCoastK.value.w = 0; coastKey = ""; return; }
  const c0 = Math.round(iOfX(controls.target.x) / T - COAST_W / 2), r0 = Math.round(jOfZ(controls.target.z) / T - COAST_W / 2);
  let missing = 0;
  for (let b = 0; b < COAST_W; b++) for (let a = 0; a < COAST_W; a++) {
    const tj = r0 + b, ti = c0 + a, k = tj + "_" + ti;
    if (tj < 0 || ti < 0 || tj >= COAST.ntj || ti >= COAST.nti || COAST.status[tj * COAST.nti + ti] !== "2" || coastPng.has(k)) continue;
    missing++; coastPng.set(k, null);
    loadPixels(`${DEMDIR}coast/${k}.png`).then((im) => { coastPng.set(k, new Uint8Array(im.rgba)); coastKey = ""; })
      .catch(() => coastPng.set(k, new Uint8Array(4 * COAST.M * COAST.M)));
  }
  const lk = lakesOn();
  if (lk) for (let b = 0; b < COAST_W; b++) for (let a = 0; a < COAST_W; a++) {
    const tj = r0 + b, ti = c0 + a, k = tj + "_" + ti;
    if (tj < 0 || ti < 0 || tj >= LAKE.ntj || ti >= LAKE.nti || LAKE.status[tj * LAKE.nti + ti] !== "2" || lakePng.has(k)) continue;
    lakePng.set(k, null);
    loadPixels(`${DEMDIR}lakes/${k}.png`).then((im) => { lakePng.set(k, new Uint8Array(im.rgba)); coastKey = ""; })
      .catch(() => lakePng.set(k, new Uint8Array(4 * LAKE.M * LAKE.M)));
  }
  if (lakePng.size > 200) for (const [k, v] of lakePng) { if (lakePng.size <= 120) break; const [tj, ti] = k.split("_").map(Number); if (v && (tj < r0 || tj >= r0 + COAST_W || ti < c0 || ti >= c0 + COAST_W)) lakePng.delete(k); }
  const key = c0 + "_" + r0 + "_" + [...coastPng.values()].filter(Boolean).length + "_" + (lk ? 1 + [...lakePng.values()].filter(Boolean).length : 0);
  if (key !== coastKey) { coastKey = key; coastFill(c0, r0); }
  if (coastPng.size > 200) for (const [k, v] of coastPng) { if (coastPng.size <= 120) break; const [tj, ti] = k.split("_").map(Number); if (v && (tj < r0 || tj >= r0 + COAST_W || ti < c0 || ti >= c0 + COAST_W)) coastPng.delete(k); }
  u.uCoast.value = coastTex; u.uCoastK.value.set(c0 * T, r0 * T, COAST_W * T, 1);
}
// ---------- 3D buildings (OpenStreetMap footprints, osm3d.py): tiles of the finest close-up terrain level, loaded
// within ~20 km of the view while the close-up terrain is on; true height on the exaggerated terrain, walls reaching
// 20 m below the lowest ground of the outline ----------
let BLD = null, bldClock = 0, bldLoading = 0, bldMat = null, bldSun = null, bldAmb = null;
const bldTiles = new Map();
// ---------- aerial imagery (USDA NAIP, ortho3d.py): M x M pixels on the finest close-up tiles, a W x W window around the
// view in one texture, as the coast masks; outside the window (or without imagery) the terrain keeps its height colours
let ORTHO = null, orthoTex = null, orthoData = null, orthoKey = "", orthoClock = 0;
const ORTHO_W = PHONE ? 2 : 4, orthoImg = new Map();
async function loadOrthoMeta() {
  ORTHO = null;
  if (DEM && DEM.ortho) try { const r = await fetch(DEMDIR + "ortho/index.json"); ORTHO = r.ok ? await r.json() : null; } catch (e) { ORTHO = null; }
  if (ORTHO) ORTHO.has = new Set(ORTHO.tiles.map((t) => t[0] + "_" + t[1]));
  const n = ORTHO ? ORTHO_W * ORTHO.M : 1;
  orthoData = new Uint8Array(n * n * 4);
  orthoTex = new THREE.DataTexture(orthoData, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  orthoTex.magFilter = THREE.LinearFilter; orthoTex.minFilter = THREE.LinearMipmapLinearFilter; orthoTex.generateMipmaps = true;
  orthoTex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy()); orthoTex.needsUpdate = true;
  if (terrainMesh) terrainMesh.material.uniforms.uOrtho.value = orthoTex;
}
function orthoFill(c0, r0) {
  const M = ORTHO.M, n = ORTHO_W * M;
  orthoData.fill(0);
  for (let b = 0; b < ORTHO_W; b++) for (let a = 0; a < ORTHO_W; a++) {
    const px = orthoImg.get((r0 + b) + "_" + (c0 + a));
    if (!px) continue;
    for (let rr = 0; rr < M; rr++) orthoData.set(px.subarray(4 * rr * M, 4 * (rr + 1) * M), 4 * ((b * M + rr) * n + a * M));
  }
  orthoTex.needsUpdate = true;
}
function updateOrtho(now) {
  if (!ORTHO || !terrainMesh || now - orthoClock < 300) return;
  orthoClock = now;
  const u = terrainMesh.material.uniforms, T = ORTHO.T;
  const on = $("dem").checked && DEM && demLev === DEM.levels.length - 1 && camera.position.distanceTo(controls.target) < 60;
  if (!on) { u.uOrthoK.value.w = 0; orthoKey = ""; return; }
  const c0 = Math.round(iOfX(controls.target.x) / T - ORTHO_W / 2), r0 = Math.round(jOfZ(controls.target.z) / T - ORTHO_W / 2);
  for (let b = 0; b < ORTHO_W; b++) for (let a = 0; a < ORTHO_W; a++) {
    const k = (r0 + b) + "_" + (c0 + a);
    if (!ORTHO.has.has(k) || orthoImg.has(k)) continue;
    orthoImg.set(k, null);
    loadPixels(`${DEMDIR}ortho/${k}.jpg`).then((im) => { orthoImg.set(k, new Uint8Array(im.rgba)); orthoKey = ""; }).catch(() => {});
  }
  const key = c0 + "_" + r0 + "_" + [...orthoImg.values()].filter(Boolean).length;
  if (key !== orthoKey) { orthoKey = key; orthoFill(c0, r0); }
  if (orthoImg.size > 3 * ORTHO_W * ORTHO_W) for (const [k, v] of orthoImg) {  // forget far tiles (phone memory)
    if (orthoImg.size <= 2 * ORTHO_W * ORTHO_W) break;
    const [tj, ti] = k.split("_").map(Number);
    if (v && (tj < r0 || tj >= r0 + ORTHO_W || ti < c0 || ti >= c0 + ORTHO_W)) orthoImg.delete(k);
  }
  u.uOrtho.value = orthoTex; u.uOrthoK.value.set(c0 * T, r0 * T, ORTHO_W * T, 1);
}
async function loadBldMeta() {
  BLD = null;  // dem.json says whether this page has buildings (osm3d.py), so other pages make no request
  if (DEM && DEM.bld) try { const r = await fetch(BLDDIR + "index.json"); BLD = r.ok ? await r.json() : null; } catch (e) { BLD = null; }
  $("bldRow").hidden = !BLD;
  setupTour();
  if (!BLD) return;
  BLD.n = new Map(BLD.tiles.map((t) => [t[0] + "_" + t[1], t[2]]));
  bldMat = new THREE.MeshLambertMaterial({ color: 0xd9d3c9, side: THREE.DoubleSide });
  // heights on the GPU (ground x exaggeration + height above it), so the CPU copies of the vertices can be dropped
  bldMat.userData.uExag = { value: exag() };
  bldMat.onBeforeCompile = (sh) => {
    sh.uniforms.uExag = bldMat.userData.uExag;
    sh.vertexShader = "attribute vec2 aBR;\nattribute float aTone;\nuniform float uExag;\nvarying float vTone;\nvarying float vRel;\n" + sh.vertexShader.replace("#include <begin_vertex>",
      "vec3 transformed = vec3(position.x, aBR.x * uExag + aBR.y, position.z); vTone = aTone; vRel = aBR.y;");
    // a colour per building (warm stone, white, light grey, cool grey) and ambient occlusion over the lowest ~12 m
    sh.fragmentShader = "varying float vTone;\nvarying float vRel;\n" + sh.fragmentShader.replace("vec4 diffuseColor = vec4( diffuse, opacity );",
      `vec3 bc = vTone < 0.25 ? vec3(.86,.80,.70) : vTone < 0.5 ? vec3(.93,.92,.89) : vTone < 0.75 ? vec3(.78,.78,.77) : vec3(.68,.72,.76);
       bc *= 0.88 + 0.24 * fract(vTone * 9.7);
       vec4 diffuseColor = vec4(bc * (0.62 + 0.38 * smoothstep(-0.02, 0.012, vRel)), opacity);`);
  };
  bldSun = new THREE.DirectionalLight(0xffffff, 2.0);
  bldAmb = new THREE.HemisphereLight(0xe4ecf2, 0x6b6258, 1.15);
  scene.add(bldSun, bldSun.target, bldAmb);
}
async function loadBldTile(tj, ti) {
  // typed arrays sized from a first pass over the records (an iPhone tab dies on JS arrays of millions of vertices);
  // indexed: roof rings share their vertices, each wall is one quad of 4 vertices with its own flat normal
  const key = tj + "_" + ti, t = { mesh: null, used: performance.now(), n: 0, nv: 0 };
  bldTiles.set(key, t);
  bldLoading++;
  try {
    const r = await fetch(`${BLDDIR}${key}.bin`);
    if (!r.ok) throw new Error(r.status);
    const a = new Int16Array(await r.arrayBuffer()), T = BLD.T, Q = BLD.q;
    let nv = 0, ni = 0;
    for (let p = 0; p < a.length;) {
      const nr = a[p + 2]; let L = 0;
      for (let k = 0; k < nr; k++) L += a[p + 3 + k];
      nv += 5 * L; ni += 6 * L + 3 * (L - 2 + 2 * (nr - 1));
      p += 3 + nr + 2 * L;
    }
    const pos = new Float32Array(3 * nv), nrm = new Int8Array(3 * nv), br = new Float32Array(2 * nv), tone = new Uint8Array(nv);
    const idx = new Uint32Array(ni);
    let v = 0, q = 0;
    const put = (x, z, base, rel, nx, ny, nz) => { pos[3 * v] = x; pos[3 * v + 2] = z; nrm[3 * v] = Math.round(127 * nx); nrm[3 * v + 1] = Math.round(127 * ny); nrm[3 * v + 2] = Math.round(127 * nz); br[2 * v] = base; br[2 * v + 1] = rel; return v++; };
    const X = (c) => xOfI(ti * T + c / Q * T), Z = (c) => zOfJ(tj * T + c / Q * T);
    for (let p = 0; p < a.length;) {
      const base = a[p] / 2000, h = a[p + 1] / 10000, nr = a[p + 2], lens = Array.from(a.subarray(p + 3, p + 3 + nr));
      p += 3 + nr;
      const rings = lens.map((n) => { const ring = []; for (let k = 0; k < n; k++, p += 2) ring.push(new THREE.Vector2(X(a[p]), Z(a[p + 1]))); return ring; });
      const v0 = v;
      for (const ring of rings) for (const P of ring) put(P.x, P.y, base, h, 0, 1, 0);
      const tris = THREE.ShapeUtils.triangulateShape(rings[0], rings.slice(1));
      const all = rings.flat();
      for (const tri of tris) if (q + 3 <= ni) {  // wound counter-clockwise seen from above, so the up normal is the front face's
        const A = all[tri[0]], B = all[tri[1]], C = all[tri[2]], up = (B.y - A.y) * (C.x - A.x) - (B.x - A.x) * (C.y - A.y) > 0;
        idx[q++] = v0 + tri[0]; idx[q++] = v0 + (up ? tri[1] : tri[2]); idx[q++] = v0 + (up ? tri[2] : tri[1]);
      }
      for (const ring of rings) for (let k = 0; k < ring.length; k++) {
        const A = ring[k], B = ring[(k + 1) % ring.length], dx = B.x - A.x, dz = B.y - A.y, l = Math.hypot(dx, dz) || 1;
        const nx = -dz / l, nz = dx / l;  // the front face's side for this winding
        const w0 = put(A.x, A.y, base, -0.02, nx, 0, nz), w1 = put(B.x, B.y, base, -0.02, nx, 0, nz);
        const w2 = put(B.x, B.y, base, h, nx, 0, nz), w3 = put(A.x, A.y, base, h, nx, 0, nz);
        idx[q++] = w0; idx[q++] = w1; idx[q++] = w2; idx[q++] = w0; idx[q++] = w2; idx[q++] = w3;
      }
      tone.fill(((t.n * 2654435761) >>> 24) & 255, v0, v);  // one hashed tone per building
      t.n++;
    }
    const g = new THREE.BufferGeometry();
    // free the CPU copy once on the GPU (a phone tab holds both otherwise)
    const free = function () { this.array = null; };
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3).onUpload(free));
    g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3, true).onUpload(free));
    g.setAttribute("aBR", new THREE.BufferAttribute(br, 2).onUpload(free));
    g.setAttribute("aTone", new THREE.BufferAttribute(tone, 1, true).onUpload(free));
    g.setIndex(new THREE.BufferAttribute(q < ni ? idx.slice(0, q) : idx, 1).onUpload(free));
    t.nv = nv;
    t.mesh = new THREE.Mesh(g, bldMat);
    t.mesh.frustumCulled = false;  // heights are set in the shader
    g.computeBoundingBox(); g.computeBoundingSphere();  // before the CPU copy goes (three.js sorts by the sphere)
    t.mesh.visible = false;
    if (bldTiles.get(key) === t) scene.add(t.mesh); else g.dispose();
  } catch (e) { t.failed = true; }
  bldLoading--;
}
// ---------- landmarks (landmarks3d.py): structures the footprints cannot draw, e.g. the Golden Gate Bridge ----------
// indexed meshes in cell indices from an origin; heights above sea level and the ground under each vertex (m), placed as
// the buildings (ground x exaggeration + height above it). Shown with the buildings toggle and the close-up terrain,
// out to 120 km so that they stay in an orbit; the suspenders (lines) only within 8 km.
let LMK = [];
function lmkHeights(L, e) {
  const p = L.mesh.geometry.attributes.position.array;
  for (let k = 0; k < L.h.length; k++) p[3 * k + 1] = (L.g[k] * e + L.h[k] - L.g[k]) / 1000;
  L.mesh.geometry.attributes.position.needsUpdate = true;
  L.mesh.geometry.computeVertexNormals(); L.mesh.geometry.computeBoundingSphere();
  if (L.lines) { const q = L.lines.geometry.attributes.position.array;
    for (let k = 0; k < L.lh.length; k++) q[3 * k + 1] = (L.lg[k] * e + L.lh[k] - L.lg[k]) / 1000;
    L.lines.geometry.attributes.position.needsUpdate = true; L.lines.geometry.computeBoundingSphere(); }
}
async function loadLandmarks() {
  for (const L of LMK) { scene.remove(L.mesh); if (L.lines) scene.remove(L.lines); }
  LMK = [];
  if (!(DEM && DEM.landmarks)) return;
  let J; try { const r = await fetch(BLDDIR + "landmarks.json"); if (!r.ok) return; J = await r.json(); } catch (e) { return; }
  if (!bldSun) { bldSun = new THREE.DirectionalLight(0xffffff, 2.0); bldAmb = new THREE.HemisphereLight(0xe4ecf2, 0x6b6258, 1.15); scene.add(bldSun, bldSun.target, bldAmb); }
  for (const it of J.items) {
    const v = it.v, [fi0, fj0] = it.o;
    const X = (k) => xOfI(fi0 + v[4 * k]), Z = (k) => zOfJ(fj0 + v[4 * k + 1]);
    // flat-shaded: one vertex per triangle corner
    const t = it.tri, pos = new Float32Array(t.length * 3), h = new Float32Array(t.length), g = new Float32Array(t.length);
    t.forEach((k, m) => { pos[3 * m] = X(k); pos[3 * m + 2] = Z(k); h[m] = v[4 * k + 2]; g[m] = v[4 * k + 3]; });
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const col = new THREE.Color(it.color);
    const L = { mesh: new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: col })), h, g, name: it.name };
    if (it.seg && it.seg.length) {
      const sp = new Float32Array(it.seg.length * 3), lh = new Float32Array(it.seg.length), lg = new Float32Array(it.seg.length);
      it.seg.forEach((k, m) => { sp[3 * m] = X(k); sp[3 * m + 2] = Z(k); lh[m] = v[4 * k + 2]; lg[m] = v[4 * k + 3]; });
      const lgeo = new THREE.BufferGeometry(); lgeo.setAttribute("position", new THREE.BufferAttribute(sp, 3));
      L.lines = new THREE.LineSegments(lgeo, new THREE.LineBasicMaterial({ color: col.clone().multiplyScalar(0.8) }));
      L.lh = lh; L.lg = lg; L.lines.visible = false; scene.add(L.lines);
    }
    L.mesh.visible = false; scene.add(L.mesh);
    lmkHeights(L, exag());
    LMK.push(L);
  }
}
function updateLandmarks() {
  if (!LMK.length) return;
  const on = $("bld").checked && DEM && $("dem").checked, tx = controls.target.x, tz = controls.target.z;
  const dist = camera.position.distanceTo(controls.target);
  for (const L of LMK) {
    const c = L.mesh.geometry.boundingSphere.center, near = Math.hypot(c.x - tx, c.z - tz) < 120 && dist < 200;
    L.mesh.visible = !!(on && near); if (L.lines) L.lines.visible = !!(on && near && dist < 8);
  }
}
function updateBld(now) {
  if (!BLD || now - bldClock < 300) return;
  bldClock = now;
  const dist = camera.position.distanceTo(controls.target), on = $("bld").checked;
  const fine = DEM && demLev === DEM.levels.length - 1;
  const want = new Set();
  if (on && fine && dist < 30) {
    const T = BLD.T, rad = Math.min(dist * 1.6 + 3, PHONE ? 8 : 22), tx = controls.target.x, tz = controls.target.z;
    for (let tj = Math.floor(jOfZ(tz - rad) / T); tj <= Math.floor(jOfZ(tz + rad) / T); tj++)
      for (let ti = Math.floor(iOfX(tx - rad) / T); ti <= Math.floor(iOfX(tx + rad) / T); ti++)
        if (BLD.n.has(tj + "_" + ti)) want.add(tj + "_" + ti);
    // nearest tiles first, within the vertex budget (~45 vertices a building; 8 M on phones ~ 6-8 San Francisco tiles, ~250 MB on the GPU)
    const cx = (k) => { const [tj, ti] = k.split("_").map(Number); return Math.hypot(xOfI((ti + 0.5) * T) - tx, zOfJ((tj + 0.5) * T) - tz); };
    let est = 0; const budget = PHONE || IPAD ? 8e6 : 1.2e7;
    for (const k of [...want].sort((x, y) => cx(x) - cx(y))) { est += 45 * BLD.n.get(k); if (est > budget && est > 45 * BLD.n.get(k)) want.delete(k); }
    for (const k of want) if (!bldTiles.has(k) && bldLoading < 4) { const [tj, ti] = k.split("_").map(Number); loadBldTile(tj, ti); }
  }
  let shown = 0, nb = 0;
  for (const [k, t] of bldTiles) {
    if (!t.mesh) continue;
    t.mesh.visible = want.has(k);
    if (t.mesh.visible) { t.used = now; shown++; nb += t.n; }
  }
  // keep hidden tiles for a quick return, within a vertex budget (a phone tab has a few hundred MB)
  let total = 0; for (const t of bldTiles.values()) total += t.nv || 0;
  const budget = PHONE || IPAD ? 8e6 : 1.2e7;
  if (total > budget) {
    const old = [...bldTiles.entries()].filter(([, t]) => t.mesh && !t.mesh.visible).sort((x, y) => x[1].used - y[1].used);
    for (const [k, t] of old) { if (total <= budget) break; total -= t.nv; scene.remove(t.mesh); t.mesh.geometry.dispose(); bldTiles.delete(k); }
  }
  if (bldSun && terrainMesh) {  // the terrain's light (sun by day, dimmed fixed light at night)
    const u = terrainMesh.material.uniforms, d = u.uDayLight ? u.uDayLight.value : 1;
    bldSun.position.copy(u.uLight.value); bldSun.intensity = 2.0 * d * (u.uSunUp ? 0.35 + 0.65 * u.uSunUp.value : 1);
    bldAmb.intensity = 1.15 * d;
  }
  $("bldV").textContent = !on ? "off" : !(DEM && $("dem").checked) ? "needs close-up terrain" : !want.size ? "zoom in near a pilot city"
    : `${nb.toLocaleString("en")} · ${shown} tile${shown === 1 ? "" : "s"}`;
}
// height (m) of the shown close-up tiles at fractional cell (fi, fj), NaN where none is shown
function demAt(fi, fj) {
  const L = DEM.levels[demLev], T = L.T, S = L.S, ti = Math.floor(fi / T), tj = Math.floor(fj / T);
  const t = demTiles.get(`${demLev}/${tj}_${ti}`);
  if (!t || !t.mesh || !t.mesh.visible) return NaN;
  const a = (fi - ti * T) / T * (S - 1), b = (fj - tj * T) / T * (S - 1), i = Math.min(Math.floor(a), S - 2), j = Math.min(Math.floor(b), S - 2), u = a - i, v = b - j;
  const h = (k) => Math.max(0, t.h[k]), k = j * S + i;
  return (1 - v) * ((1 - u) * h(k) + u * h(k + 1)) + v * ((1 - u) * h(k + S) + u * h(k + S + 1));
}
function updateDem(now) {
  if (!DEM || !terrainMesh || now - demClock < 250) return;
  demClock = now;
  const dist = camera.position.distanceTo(controls.target), on = $("dem").checked;
  const kx = G.kx, T0 = DEM.levels[0].T * kx, T1 = DEM.levels[DEM.levels.length - 1].T * kx;
  let lev = -1;
  if (on) lev = dist < 2.8 * T1 ? DEM.levels.length - 1 : dist < 3.0 * T0 ? 0 : -1;
  const L = lev >= 0 ? DEM.levels[lev] : null, want = new Set();
  if (L) {
    const T = L.T, rad = Math.min(dist * 1.4 + T * kx * 0.5, 3.4 * T * kx), tx = controls.target.x, tz = controls.target.z;
    const i0 = Math.max(Math.floor(iOfX(tx - rad) / T), Math.floor(REG.i0 / T)), i1 = Math.min(Math.floor(iOfX(tx + rad) / T), Math.floor(REG.i1 / T));
    const j0 = Math.max(Math.floor(jOfZ(tz - rad) / T), Math.floor(REG.j0 / T)), j1 = Math.min(Math.floor(jOfZ(tz + rad) / T), Math.floor(REG.j1 / T));
    for (let tj = j0; tj <= j1; tj++) for (let ti = i0; ti <= i1; ti++) if (DEM.sets[lev].has(tj + "_" + ti)) want.add(`${lev}/${tj}_${ti}`);
    for (const key of want) if (!demTiles.has(key) && demLoading < 6) { const [l, r] = key.split("/"), [tj, ti] = r.split("_").map(Number); loadDemTile(Number(l), tj, ti); }
  }
  // show the wanted tiles that are ready; mask the base under them
  const key = lev + "|" + [...want].filter((k) => demTiles.get(k)?.mesh).join(",");
  if (key !== demKey) {
    demKey = key; demMaskData.fill(0);
    for (const [k, t] of demTiles) {
      const vis = want.has(k) && !!t.mesh;
      if (t.mesh) t.mesh.visible = vis;
      if (!vis) continue;
      t.used = now;
      const f = DEM.levels[t.lev].T / DEM.Tm;
      for (let b = 0; b < f; b++) for (let a = 0; a < f; a++) { const mj = t.tj * f + b, mi = t.ti * f + a; if (mj < demMy && mi < demMx) demMaskData[mj * demMx + mi] = 255; }
    }
    demMaskTex.needsUpdate = true;
    const u = terrainMesh.material.uniforms;
    u.uDemMask.value = demMaskTex; u.uDemK.value.set(G.nx, G.ny, DEM.Tm * demMx, DEM.Tm * demMy); u.uDemOn.value = lev >= 0 ? 1 : 0;
    demLev = lev;
    for (const q of particles || []) q.hist.length = 0;
  }
  // GPU memory: drop the least recently shown tiles beyond 160
  if (demTiles.size > 160) {
    const old = [...demTiles.entries()].filter(([, t]) => t.mesh && !t.mesh.visible).sort((a, b) => a[1].used - b[1].used);
    for (const [k, t] of old.slice(0, demTiles.size - 160)) { scene.remove(t.mesh); t.mesh.geometry.dispose(); demTiles.delete(k); }
  }
  $("demV").textContent = !on ? "off" : lev < 0 ? "zoom in for close-up terrain" : `${Math.round(L.T / (L.S - 1) * kx * 1000)} m · ${key.split("|")[1] ? key.split("|")[1].split(",").length : 0} tiles`;
}

// ---------- wind trails: screen-space ribbons (instanced quads, one per trail segment) ----------
const NP = PHONE ? 2200 : 3600, NL = 12, SEG = NP * (NL - 1);
let particles = null, ribGeo, ribbons, uField = null, vField = null, histClock = 0;
const BAND_COL = C.WIND_BANDS.map((b) => C.hex(b[1]));
const regW = () => (REG.i1 - REG.i0) * G.kx, regH = () => (REG.j1 - REG.j0) * G.kz;
const regSize = () => Math.max(regW(), regH());

function makeRibbons() {
  ribGeo = new THREE.InstancedBufferGeometry();
  ribGeo.setAttribute("position", new THREE.Float32BufferAttribute([0, -1, 0, 1, -1, 0, 0, 1, 0, 1, 1, 0], 3));
  ribGeo.setIndex([0, 1, 2, 2, 1, 3]);
  for (const [name, size] of [["a", 3], ["b", 3], ["c", 4], ["w", 1]]) {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(SEG * size), size);
    attr.setUsage(THREE.DynamicDrawUsage);
    ribGeo.setAttribute(name, attr);
  }
  ribGeo.instanceCount = SEG;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uRes: { value: new THREE.Vector2(innerWidth, innerHeight) } },
    vertexShader: `
      attribute vec3 a; attribute vec3 b; attribute vec4 c; attribute float w;
      uniform vec2 uRes; varying vec4 vC;
      void main(){
        vec4 pa = projectionMatrix * modelViewMatrix * vec4(a, 1.0);
        vec4 pb = projectionMatrix * modelViewMatrix * vec4(b, 1.0);
        vec2 sa = pa.xy / pa.w * uRes * 0.5, sb = pb.xy / pb.w * uRes * 0.5;
        vec2 d = sb - sa; float L = length(d);
        vec2 dir = L > 1e-4 ? d / L : vec2(1.0, 0.0);
        vec2 nrm = vec2(-dir.y, dir.x);
        vec4 p = mix(pa, pb, position.x);
        p.xy += nrm * position.y * w * 0.5 / (uRes * 0.5) * p.w;
        vC = (w > 0.0 && L > 1e-4) ? c : vec4(0.0);
        gl_Position = p;
      }`,
    fragmentShader: `precision highp float; varying vec4 vC; void main(){ if(vC.a < 0.01) discard; gl_FragColor = vC; }`,
  });
  ribbons = new THREE.Mesh(ribGeo, mat);
  ribbons.frustumCulled = false;
  ribbons.renderOrder = 2;
  scene.add(ribbons);
  particles = Array.from({ length: NP }, () => spawn({ hist: [] }, true));
}

function spawn(p, first) {
  p.x = xOfI(REG.i0) + Math.random() * regW();
  p.z = zOfJ(REG.j0) + Math.random() * regH();
  p.life = 2.5 + Math.random() * 4;
  p.age = first ? Math.random() * p.life : 0;
  p.hist.length = 0;
  return p;
}
function respawnAll() { for (const p of particles) spawn(p, true); }

// bilinear 10 m wind of the current hour at scene (x, z), turned to scene axes (x east along the rows, z south)
function windAt(x, z) {
  const fi = iOfX(x), fj = jOfZ(z);
  if (!(fi >= 0 && fj >= 0 && fi <= G.nx - 1 && fj <= G.ny - 1) || !uField) return null;
  const i = Math.min(Math.floor(fi), G.nx - 2), j = Math.min(Math.floor(fj), G.ny - 2), a = fi - i, b = fj - j, n = G.nx;
  const bl = (f) => (f[j * n + i] * (1 - a) + f[j * n + i + 1] * a) * (1 - b) + (f[(j + 1) * n + i] * (1 - a) + f[(j + 1) * n + i + 1] * a) * b;
  const u = bl(uField), v = bl(vField);
  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  if (G.type === "ll") return [u, -v];
  const al = GR.north(GR.latlon(fj, fi)[1]), ca = Math.cos(al), sa = Math.sin(al);
  return [u * ca + v * sa, -(-u * sa + v * ca)];
}

function stepRibbons(dt) {
  if (!particles || !uField) return;
  const show = $("trails").checked;
  ribbons.visible = show;
  if (!show) return;
  const k = 2.2 * Number($("spd").value) * Math.max(1, regSize() / 900), e = exag();
  histClock += dt;
  const record = histClock > 0.06;
  if (record) histClock = 0;
  const A = ribGeo.attributes.a.array, B = ribGeo.attributes.b.array, Cc = ribGeo.attributes.c.array, Wd = ribGeo.attributes.w.array;
  let s = 0;
  const nAct = Math.round(NP * Number($("dens").value));
  for (let ip = 0; ip < NP; ip++) {
    const p = particles[ip];
    if (ip >= nAct) { for (let q = 0; q < NL - 1; q++, s++) Wd[s] = 0; continue; }
    p.age += dt;
    const w = windAt(p.x, p.z);
    if (!w || p.age > p.life || !Number.isFinite(terrainAt(p.x, p.z))) spawn(p, false);
    else { p.x += w[0] * k * dt; p.z += w[1] * k * dt; p.kmh = Math.hypot(w[0], w[1]) * 3.6; }
    const y = terrainAt(p.x, p.z);
    if (record) {
      if (Number.isFinite(y)) p.hist.push([p.x, y / 1000 * e + 0.35 + 0.02 * e, p.z]);
      if (p.hist.length > NL) p.hist.shift();
    }
    const band = C.windBand(p.kmh || 0), col = BAND_COL[band], width = C.WIND_BANDS[band][2];
    const fade = Math.min(1, p.age / 0.6, (p.life - p.age) / 0.6);
    const h = p.hist, m = h.length;
    for (let q = 0; q < NL - 1; q++, s++) {
      if (q < m - 1) {
        const P = h[q], Q = h[q + 1];
        A[3 * s] = P[0]; A[3 * s + 1] = P[1]; A[3 * s + 2] = P[2];
        B[3 * s] = Q[0]; B[3 * s + 1] = Q[1]; B[3 * s + 2] = Q[2];
        const alpha = Math.max(0, fade) * (0.15 + 0.85 * (q + 1) / (m - 1));
        Cc[4 * s] = col[0]; Cc[4 * s + 1] = col[1]; Cc[4 * s + 2] = col[2]; Cc[4 * s + 3] = alpha;
        Wd[s] = width * (0.5 + 0.5 * (q + 1) / (m - 1));
      } else Wd[s] = 0;
    }
  }
  for (const n of ["a", "b", "c", "w"]) ribGeo.attributes[n].needsUpdate = true;
}

// ---------- falling rain and snow near the view: streaks and flakes from the hour's model precipitation ----------
// Drops are seeded around the point the camera looks at (a disc that grows with the viewing distance), kept with a
// probability that rises with the cell's hourly precipitation (all kept from 8 mm/h), as snow where the terrain is
// above the model's snow level. Sizes and speeds follow the viewing distance so that they read at every zoom; the
// slant follows the 10 m wind. Rain makes a short ring where it lands (optional splashes).
const ND = PHONE ? 6000 : 20000, NSPL = PHONE ? 600 : 2000;
let drops = null, rainGeo, rainLines, snowGeo, snowPts, splGeo, splPts, splK = 0, dropClock = 0;
const softVS = (size) => `attribute float a; varying float va; uniform float uSize; uniform float uPR;
void main(){ va = a; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; ${size} }`;
function makeDrops() {
  drops = Array.from({ length: ND }, () => ({ x: 0, y: 0, z: 0, g: 0, live: false, snow: false, ph: Math.random() * 6.283 }));
  const mk = (n, per) => { const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * per * 3), 3)); g.setAttribute("a", new THREE.BufferAttribute(new Float32Array(n * per), 1)); return g; };
  rainGeo = mk(ND, 2); snowGeo = mk(ND, 1); splGeo = mk(NSPL, 1);
  for (const g of [rainGeo, snowGeo, splGeo]) g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
  rainLines = new THREE.LineSegments(rainGeo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uSize: { value: 1 }, uPR: { value: 1 } },
    vertexShader: softVS(""),
    fragmentShader: `varying float va; void main(){ gl_FragColor = vec4(0.78, 0.86, 0.95, va * 0.75); }`,
  }));
  snowPts = new THREE.Points(snowGeo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uSize: { value: 30 }, uPR: { value: renderer.getPixelRatio() } },
    vertexShader: softVS("gl_PointSize = a > 0.0 ? clamp(uSize / -mv.z, 1.5, 7.0) * uPR : 0.0;"),
    fragmentShader: `varying float va; void main(){ float r = length(gl_PointCoord - 0.5); if(r > 0.5) discard; gl_FragColor = vec4(1.0, 1.0, 1.0, va * (1.0 - smoothstep(0.15, 0.5, r))); }`,
  }));
  splPts = new THREE.Points(splGeo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uSize: { value: 30 }, uPR: { value: renderer.getPixelRatio() } },
    vertexShader: softVS("gl_PointSize = a > 0.0 ? clamp(uSize / -mv.z, 2.0, 14.0) * (0.4 + (1.0 - a)) * uPR : 0.0;"),
    fragmentShader: `varying float va; void main(){ vec2 d = gl_PointCoord - 0.5; d.y *= 2.2; float r = length(d), w = 0.5 * (1.15 - va);
      float ring = 1.0 - smoothstep(0.0, 0.09, abs(r - w)); if(ring <= 0.01) discard; gl_FragColor = vec4(0.85, 0.92, 1.0, ring * va * 0.8); }`,
  }));
  for (const o of [rainLines, snowPts, splPts]) { o.frustumCulled = false; o.renderOrder = 2; scene.add(o); }
}
function stepDrops(dt) {
  if (!drops) return;
  const on = $("drops").checked && !!R && hour > 0;
  rainLines.visible = snowPts.visible = splPts.visible = on;
  if (!on) return;
  dropClock += dt;
  const e = exag(), dist = camera.position.distanceTo(controls.target), tx = controls.target.x, tz = controls.target.z;
  const rad = Math.min(regSize() * 0.6, Math.max(1.0, dist * 0.8)); // km around the look-at point
  const top = Math.min(3.0 * e, Math.max(0.12, dist * 0.35));     // column height (scene units) the drops fall through
  const len = Math.max(0.004, dist * 0.012), vr = top / 1.4, vs = vr * 0.18;
  const nAct = Math.round(ND * Number($("dropsN").value)), splash = $("splash").checked;
  const RP = rainGeo.attributes.position.array, RA = rainGeo.attributes.a.array;
  const SP = snowGeo.attributes.position.array, SA = snowGeo.attributes.a.array;
  const PP = splGeo.attributes.position.array, PA = splGeo.attributes.a.array;
  for (let k = 0; k < NSPL; k++) if (PA[k] > 0) PA[k] = Math.max(0, PA[k] - dt / 0.35);
  for (let i = 0; i < ND; i++) {
    const d = drops[i];
    if (i >= nAct) { d.live = false; RA[2 * i] = RA[2 * i + 1] = 0; SA[i] = 0; continue; }
    if (!d.live) {
      RA[2 * i] = RA[2 * i + 1] = 0; SA[i] = 0;
      const r = rad * Math.sqrt(Math.random()), t = Math.random() * 6.283, x = tx + r * Math.cos(t), z = tz + r * Math.sin(t);
      const cl = cellAt(x, z);
      if (!cl) continue;
      const c = cl[0] * G.nx + cl[1];
      if (COVER && !COVER[c]) continue;
      const p = 0;  // no falling rain in the CO2 viewer (wxData holds CO2)
      if (p < 0.05 || Math.random() > Math.sqrt(p / 8)) continue;
      const gm = terrainAt(x, z);
      if (!Number.isFinite(gm)) continue;
      d.x = x; d.z = z; d.g = gm / 1000 * e; d.y = d.g + top * Math.random(); d.live = true;
      d.snow = gm >= wxData[4 * c + 1] / 255 * ZSHI && (wxData[4 * c + 1] < 255);
      continue;
    }
    const w = windAt(d.x, d.z) || [0, 0];
    if (d.snow) {
      d.y -= vs * dt;
      d.x += (w[0] * 0.08 * len + Math.sin(dropClock * 1.7 + d.ph) * 0.25 * len) * dt * 3;
      d.z += (w[1] * 0.08 * len + Math.cos(dropClock * 1.3 + d.ph) * 0.25 * len) * dt * 3;
    } else { d.y -= vr * dt; d.x += w[0] * 0.04 * len * vr / len * dt; d.z += w[1] * 0.04 * len * vr / len * dt; }
    const gm = terrainAt(d.x, d.z);
    if (!Number.isFinite(gm)) { d.live = false; continue; }
    d.g = gm / 1000 * e;
    if (d.y <= d.g) {
      d.live = false; RA[2 * i] = RA[2 * i + 1] = 0; SA[i] = 0;
      if (!d.snow && splash) { const k = splK++ % NSPL; PP[3 * k] = d.x; PP[3 * k + 1] = d.g + 0.002 * e + len * 0.05; PP[3 * k + 2] = d.z; PA[k] = 1; }
      continue;
    }
    if (d.snow) { SP[3 * i] = d.x; SP[3 * i + 1] = d.y; SP[3 * i + 2] = d.z; SA[i] = Math.min(1, (d.y - d.g) / (0.05 * top) + 0.2) * 0.9; }
    else {
      const sx = w[0] * 0.04 * len, sz = w[1] * 0.04 * len; // slant with the wind
      RP[6 * i] = d.x - sx; RP[6 * i + 1] = d.y + len; RP[6 * i + 2] = d.z - sz;
      RP[6 * i + 3] = d.x; RP[6 * i + 4] = Math.max(d.g, d.y); RP[6 * i + 5] = d.z;
      RA[2 * i] = 0; RA[2 * i + 1] = 1;
    }
  }
  snowPts.material.uniforms.uSize.value = 0.004 * innerHeight * 1.0 * 6;
  splPts.material.uniforms.uSize.value = 0.004 * innerHeight * 8;
  for (const g of [rainGeo, snowGeo, splGeo]) { g.attributes.position.needsUpdate = true; g.attributes.a.needsUpdate = true; }
}

// ---------- 3D cloud: weather volume, edge detail, sunlight, self-shadowing, terrain shadows, quality tiers ----------
// Where the clouds are comes from the weather volume. For every RSUB-th cell, the humidity (or, where the data have it,
// the model's cloud liquid + ice water) of the pressure levels is put at the levels' own geopotential heights (h<p>,
// the standard height where a file has none). It is interpolated linearly in height onto NZB steps from 0 to the top:
// a 3D texture (x, y, height), drawn with the same vertical exaggeration as the terrain, and the two model frames
// around the hour are blended in the shader. Humidity clouds: the humidity passes a threshold that rises with pressure
// (60 % at 300 hPa, 90 % at 1000 hPa, times the slider / 75), soft over 8 %. Condensate clouds: liquid + ice water from
// 0.004 to 0.08 g/kg.
// Edge detail (after Guerrilla Games' Nubis): a tileable 3D noise in physical km (stable while the camera moves and the
// frames blend) erodes the soft edges of that coverage, never its core, so the eye, bands and clear slots stay where
// the weather puts them; slider 0 = the original volume.
// Light: the sun from the displayed UTC time at the view centre, in scene axes; the optical depth towards the sun
// (self-shadowing, 0-6 samples by quality tier) with a Beer-powder term, a Henyey-Greenstein phase for bright backlit
// edges, a sky ambient; twilight colours, and night = ambient only.
// Rendered into a low-resolution target (scale by quality tier) and composited over the scene; fewer steps while the
// camera or the timeline moves, full steps once it settles. Terrain shadows: a low-resolution texture over the region
// with the sunlight transmitted through the volume along the solar direction (recomputed when the frame, the sun, the
// exaggeration or the region changes). The ray-march stops at the terrain (heights of the region lattice).
const NZB = 64;
let cloudMesh = null, cloudScene = null, cloudRT = null, cloudQuad = null, volCache = new Map(), terTex = null, noiseTex = null;
let shadowRT = null, shadowScene = null, shadowCam = null, shadowKey = "";
let CSRC = "r"; // cloud source: r humidity, w condensate, c cloud fraction held to the model cloud cover
const csrc = () => (CSRC !== "r" && !RLEV.some((p) => has(CSRC + p)) ? "r" : CSRC); // the run's own: humidity if it lacks the chosen one
const SUN = { el: 45, az: 180, dir: new THREE.Vector3(0, 1, 0) };
// quality tiers: cloud render scale, ray steps still / moving, self-shadow samples, edge detail, terrain shadow texture
const TIERS = {
  high: { scale: 0.75, steps: 128, move: 64, shadow: 6, detail: true, tshadow: 256 },
  medium: { scale: 0.5, steps: 96, move: 48, shadow: 4, detail: true, tshadow: 192 },
  low: { scale: 0.38, steps: 56, move: 32, shadow: 2, detail: false, tshadow: 0 },
  off: null,
};
const IPAD = /iPad/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const AUTO0 = PHONE ? "low" : IPAD || matchMedia("(pointer: coarse)").matches ? "medium" : "high";
let QUAL = AUTO0, QMODE = "auto", moving = 0, lastMove = 0;
const perf = { ema: 16, slow: 0, n: 0 };

const cloudVS = `
out vec3 vWorld;
void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
// shared GLSL: volume lookup, coverage, edge detail
const cloudCommon = `
precision highp float; precision highp sampler3D;
uniform sampler3D uVolA; uniform sampler3D uVolB; uniform float uMix; uniform sampler3D uNoise;
uniform sampler2D uTer; uniform vec3 uBMin; uniform vec3 uBMax;
uniform vec4 uCell; uniform vec4 uLat; uniform vec2 uLatN; uniform vec3 uVol; uniform float uTop;
uniform float uExag; uniform float uThr; uniform vec2 uBand; uniform float uSrc; uniform float uDetail; uniform float uMean;
float presAt(float zkm){ return zkm < 11.0 ? 1013.25 * pow(max(1.0 - 0.0225577 * zkm, 0.01), 5.25588) : 226.3 * exp(-(zkm - 11.0) / 6.34); }
float terrainKm(vec2 xz){
  float fi = xz.x / uCell.x + uCell.z, fj = xz.y / uCell.y + uCell.w;
  vec2 ab = vec2((fi - uLat.x) / (uLat.y - uLat.x), (fj - uLat.z) / (uLat.w - uLat.z));
  if(ab.x < 0.0 || ab.y < 0.0 || ab.x > 1.0 || ab.y > 1.0) return 1e6;
  return max(texture(uTer, (ab * (uLatN - 1.0) + 0.5) / uLatN).r, 0.0) / 1000.0;
}
// coverage 0..1 from the weather volume at scene point p
float coverage(vec3 p){
  float zkm = p.y / uExag, top = uTop;
  if(zkm < uBand.x - 0.4 || zkm > min(uBand.y + 0.4, top)) return 0.0;
  float fi = p.x / uCell.x + uCell.z, fj = p.z / uCell.y + uCell.w;
  vec3 uvw = vec3((fi / uVol.z + 0.5) / uVol.x, (fj / uVol.z + 0.5) / uVol.y, zkm / uTop);
  float v = mix(texture(uVolA, uvw).r, texture(uVolB, uvw).r, uMix), c;
  if(uSrc > 1.5){ // cloud fraction: broken cloud of that fraction, the gaps from a slow noise in physical km
    if(uMean > 0.5) c = smoothstep(0.02, 0.08, v) * v; // its average (terrain shadows: the gaps' sub-km noise
    else {                                               // sampled on the shadow map's km texels made a grid)
      float n = smoothstep(0.22, 0.78, texture(uNoise, vec3(p.x, zkm * 2.5, p.z) / 23.0).r);
      c = smoothstep(0.02, 0.08, v) * smoothstep(1.0 - v - 0.1, 1.0 - v + 0.1, n);
    }
  }
  else if(uSrc > 0.5){ float w = v * v * 0.6; c = smoothstep(0.004, 0.08, w); }
  else { float thr = min(0.99, (0.60 + 0.30 * clamp((presAt(zkm) - 300.0) / 700.0, 0.0, 1.0)) * uThr); c = smoothstep(thr, thr + 0.08, v); }
  float edge = smoothstep(uBand.x - 0.4, uBand.x + 0.1, zkm) * (1.0 - smoothstep(min(uBand.y, top) - 0.3, min(uBand.y + 0.4, top), zkm));
  return c * edge;
}
// liquid share of the cloud at p (G channel of the volume): 1 liquid, 0 ice
float liquid(vec3 p){
  float fi = p.x / uCell.x + uCell.z, fj = p.z / uCell.y + uCell.w;
  vec3 uvw = vec3((fi / uVol.z + 0.5) / uVol.x, (fj / uVol.z + 0.5) / uVol.y, p.y / uExag / uTop);
  return mix(texture(uVolA, uvw).g, texture(uVolB, uvw).g, uMix);
}
// edge detail: erode the coverage near its edges with noise in physical km (x, z scene km; y the true height)
float detailed(vec3 p, float c, float lod){
  if(uDetail <= 0.001 || c <= 0.0) return c;
  vec3 q = vec3(p.x, p.y / uExag * 2.5, p.z); // the billows a little flatter than tall
  float n1 = texture(uNoise, q / 38.0).r, n = n1;
  if(lod > 0.5) n = 0.7 * n1 + 0.3 * texture(uNoise, q / 9.0).r;
  float lo = uDetail * 0.75 * (1.0 - n);
  return clamp((c - lo) / max(1.0 - lo, 0.05), 0.0, 1.0);
}`;
const cloudFS = `${cloudCommon}
in vec3 vWorld; out vec4 outColor;
uniform int uSteps; uniform int uShadowN; uniform float uDens; uniform float uNear;
uniform vec3 uSun; uniform vec3 uSunCol; uniform vec3 uAmb; uniform float uDay; uniform float uFine; uniform float uSee;
float hg(float c, float g){ float g2 = g * g; return (1.0 - g2) / (4.0 * 3.14159 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }
void main(){
  vec3 ro = cameraPosition, rd = normalize(vWorld - ro);
  vec3 inv = 1.0 / rd, t0s = (uBMin - ro) * inv, t1s = (uBMax - ro) * inv;
  vec3 tmin = min(t0s, t1s), tmax = max(t0s, t1s);
  float t0 = max(max(max(tmin.x, tmin.y), tmin.z), 0.0), t1 = min(min(tmax.x, tmax.y), tmax.z);
  if(t1 <= t0) discard;
  float dt = (t1 - t0) / float(uSteps);
  float jit = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
  // sun direction in scene units (vertical exaggerated like the terrain), per km of path
  vec3 sunStep = normalize(vec3(uSun.x, uSun.y * uExag, uSun.z));
  float kmPerUnit = length(vec3(uSun.x, uSun.y * uExag, uSun.z)) / length(uSun); // scene units per physical km along the sun
  float cosv = dot(rd, sunStep), phase = mix(0.75, 2.4 * hg(cosv, 0.6) + 0.35, 0.6);
  float T = 1.0; vec3 col = vec3(0.0);
  for(int i = 0; i < 256; i++){
    if(i >= uSteps) break;
    float tt = t0 + (float(i) + jit) * dt;
    vec3 p = ro + rd * tt;
    if(p.y / uExag < terrainKm(p.xz)) break;
    float c = coverage(p);
    if(c <= 0.002) continue;
    float a = detailed(p, c, tt < 0.6 * uNear * 6.0 ? 1.0 : 0.0) * smoothstep(0.25 * uNear, uNear, tt);
    // texture: fine billows and holes inside the cloud as well as at its edges (two octaves at ~5 and ~1.7 km)
    if(uFine > 0.001){ vec3 q = vec3(p.x, p.y / uExag * 2.5, p.z); float n2 = 0.6 * texture(uNoise, q / 5.0).r + 0.4 * texture(uNoise, q / 1.7).r;
      a *= mix(1.0, 1.7 * smoothstep(0.3, 0.8, n2), uFine); }
    if(a <= 0.002) continue;
    // optical depth towards the sun (self-shadowing), samples at growing distances up to ~8 km
    float od = 0.0;
    for(int s = 0; s < 6; s++){
      if(s >= uShadowN) break;
      float d = 0.35 * pow(1.75, float(s));
      vec3 q = p + sunStep * d * kmPerUnit;
      od += coverage(q) * d * 0.9;
    }
    // Beer's law with a multiple-scattering floor (deep cloud keeps some light, as in Nubis) and a soft powder term
    float beer = max(exp(-0.6 * od), 0.65 * exp(-0.12 * od)), powder = 1.0 - exp(-2.0 * (od + a));
    float sunl = uDay * beer * mix(1.0, powder * 1.6, 0.35) * phase;
    float h = clamp((p.y / uExag) / max(uTop, 1.0), 0.0, 1.0);
    vec3 lc = uSunCol * sunl + uAmb * (0.55 + 0.45 * h);
    // optical thickness: ice cloud thinner than liquid cloud for the same cover (extinction ratio ~1:5, as liquid
    // water vs ice water per kg); the humidity and condensate sources keep the full value (G = 1)
    float al = 1.0 - exp(-a * uDens * dt * mix(0.22, 1.0, liquid(p)));
    col += T * al * lc;
    T *= 1.0 - al;
    if(T < 0.02) break;
  }
  if(T > 0.995) discard;
  outColor = vec4(col, 1.0 - T) * (1.0 - uSee); // premultiplied: composited with ONE, ONE_MINUS_SRC_ALPHA; see-through keeps the terrain visible
}`;
// terrain shadow texture: for each texel over the region, the sunlight transmitted from the top of the volume down to
// the terrain along the solar direction
const shadowFS = `${cloudCommon}
in vec2 vUv; out vec4 outColor;
uniform vec3 uSun; uniform float uDens;
void main(){
  vec2 xz = mix(uBMin.xz, uBMax.xz, vUv);
  float g = terrainKm(xz);
  if(g > 1e5 || uSun.y <= 0.0){ outColor = vec4(1.0); return; }
  vec3 sunStep = normalize(vec3(uSun.x, uSun.y * uExag, uSun.z));
  float kmPerUnit = length(vec3(uSun.x, uSun.y * uExag, uSun.z)) / length(uSun);
  vec3 p0 = vec3(xz.x, g * uExag, xz.y);
  float tTop = max(0.0, (uTop * uExag - p0.y) / max(sunStep.y, 0.02));
  float od = 0.0, n = 24.0, ds = tTop / n;
  for(int i = 0; i < 24; i++){
    vec3 p = p0 + sunStep * (float(i) + 0.5) * ds;
    float c = coverage(p);
    if(c > 0.0) od += (uMean > 0.5 ? c : detailed(p, c, 0.0)) * ds / kmPerUnit;
  }
  outColor = vec4(vec3(exp(-od * uDens * 4.0)), 1.0);
}`;
const quadVS = `out vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function cloudUniforms() {
  return {
    uVolA: { value: null }, uVolB: { value: null }, uMix: { value: 0 }, uNoise: { value: noiseTex }, uTer: { value: null }, uMean: { value: 0 },
    uBMin: { value: new THREE.Vector3() }, uBMax: { value: new THREE.Vector3() },
    uCell: { value: new THREE.Vector4(G.kx, G.kz, CX, CZ) }, uLat: { value: new THREE.Vector4() }, uLatN: { value: new THREE.Vector2() },
    uVol: { value: new THREE.Vector3(RW, RH, M.rsub || 2) }, uTop: { value: cloudTop() },
    uExag: { value: 8 }, uThr: { value: 1 }, uBand: { value: new THREE.Vector2(0, 20) }, uSrc: { value: 0 }, uDetail: { value: 0.5 },
    uDens: { value: 0.06 }, uSun: { value: new THREE.Vector3(0, 1, 0) },
  };
}
function maxTex3D() {
  const gl = renderer.getContext();
  return gl.getParameter ? gl.getParameter(gl.MAX_3D_TEXTURE_SIZE) || 0 : 0;
}
function makeClouds() {
  if (cloudMesh || !RLEV.length) return;
  if (!renderer.capabilities.isWebGL2 || maxTex3D() < Math.max(RW, RH, NZB)) { QUAL = "off"; QMODE = "off"; return; }
  const nn = PHONE ? 32 : 48;
  noiseTex = new THREE.Data3DTexture(C.cloudNoise(nn), nn, nn, nn);
  noiseTex.format = THREE.RedFormat; noiseTex.type = THREE.UnsignedByteType;
  noiseTex.wrapS = noiseTex.wrapT = noiseTex.wrapR = THREE.RepeatWrapping;
  noiseTex.minFilter = noiseTex.magFilter = THREE.LinearFilter; noiseTex.unpackAlignment = 1; noiseTex.needsUpdate = true;
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.translate(0.5, 0.5, 0.5);
  const u = cloudUniforms();
  Object.assign(u, {
    uSteps: { value: 96 }, uShadowN: { value: 4 }, uNear: { value: 20 }, uFine: { value: 0.6 }, uSee: { value: 0.3 },
    uSunCol: { value: new THREE.Color(1, 1, 1) }, uAmb: { value: new THREE.Color(0.35, 0.38, 0.45) }, uDay: { value: 1 },
  });
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: cloudVS, fragmentShader: cloudFS, side: THREE.BackSide,
    transparent: false, depthWrite: false, depthTest: false, blending: THREE.NoBlending, uniforms: u,
  });
  cloudMesh = new THREE.Mesh(geo, mat);
  cloudMesh.frustumCulled = false;
  cloudScene = new THREE.Scene();
  cloudScene.add(cloudMesh);
  cloudRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.UnsignedByteType, depthBuffer: false });
  cloudRT.texture.minFilter = cloudRT.texture.magFilter = THREE.LinearFilter;
  cloudQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: quadVS, transparent: true, depthTest: false, depthWrite: false,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { uTex: { value: cloudRT.texture } },
    fragmentShader: `precision highp float; in vec2 vUv; out vec4 o; uniform sampler2D uTex; void main(){ o = texture(uTex, vUv); }`,
  }));
  cloudQuad.frustumCulled = false;
  // terrain shadow pass
  const su = cloudUniforms();
  su.uMean = { value: 1 };  // terrain shadows from the average cover of broken cloud, without the edge noise
  shadowScene = new THREE.Scene();
  shadowScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: quadVS, fragmentShader: shadowFS, uniforms: su })));
  shadowCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  resizeCloudRT();
}
function resizeCloudRT() {
  if (!cloudRT) return;
  const t = TIERS[QUAL], sc = t ? t.scale * (moving ? 0.75 : 1) : 0.25, pr = renderer.getPixelRatio();
  const w = Math.max(64, Math.round(innerWidth * pr * sc)), h = Math.max(64, Math.round(innerHeight * pr * sc));
  if (cloudRT.width !== w || cloudRT.height !== h) cloudRT.setSize(w, h);
}
function eachCloudMat(f) { if (cloudMesh) f(cloudMesh.material.uniforms); if (shadowScene) f(shadowScene.children[0].material.uniforms); }
function updateCloudBox() {
  if (!cloudMesh || !REG) return;
  const e = exag(), top = cloudTop() * e;
  const x0 = xOfI(REG.i0 - 0.5), z0 = zOfJ(REG.j0 - 0.5), x1 = xOfI(REG.i1 + 0.5), z1 = zOfJ(REG.j1 + 0.5);
  cloudMesh.position.set(x0, 0, z0);
  cloudMesh.scale.set(x1 - x0, top, z1 - z0);
  if (terTex) terTex.dispose();
  terTex = new THREE.DataTexture(Float32Array.from(terrainH), REG.nx, REG.ny, THREE.RedFormat, THREE.FloatType);
  // linear where the GPU can filter float textures (smooth cut of the cloud at the ridges), nearest otherwise
  terTex.minFilter = terTex.magFilter = renderer.extensions.has("OES_texture_float_linear") ? THREE.LinearFilter : THREE.NearestFilter;
  terTex.needsUpdate = true;
  eachCloudMat((u) => {
    u.uBMin.value.set(x0, 0, z0); u.uBMax.value.set(x1, top, z1); u.uExag.value = e;
    u.uLat.value.set(REG.i0, REG.i1, REG.j0, REG.j1); u.uLatN.value.set(REG.nx, REG.ny); u.uTer.value = terTex;
  });
  shadowKey = "";
}
const cloudTop = () => M.zstd[RLEV[RLEV.length - 1]] / 1000 + 1.0; // km
function volume(k) {
  const SRC = csrc();
  const id = R.mid + "/" + R.key + "/" + k + "/" + SRC;
  if (volCache.has(id)) return volCache.get(id);
  const n = RW * RH, nl = RLEV.length, d = new Uint8Array(n * NZB * 2), top = cloudTop() * 1000;
  const vf = RLEV.map((p) => R.fields[SRC + p]), hf = RLEV.map((p) => R.fields["h" + p]);
  const vd = RLEV.map((p) => DEC[SRC + p]), hd = RLEV.map((p) => DEC["h" + p]), hs = RLEV.map((p) => M.zstd[p]);
  // humidity: 0..1; condensate: sqrt(w / 0.6 g/kg), the same as its storage
  const norm = SRC === "w" ? (x) => Math.sqrt(Math.max(0, x) / 0.6) : (x) => x / 100;
  // liquid share (c mode): from the temperature, ~6.5 K/km above the 0 C wet-bulb height of the cell (field zs):
  // all liquid warmer than -5 C, all ice colder than -40 C
  const phase = SRC === "c" && R.fields.zs, rs = M.rsub || 2, zsF = R.fields.zs, Dz = DEC.zs;
  const hz = new Float32Array(nl), rv = new Float32Array(nl);
  for (let c = 0; c < n; c++) {
    for (let l = 0; l < nl; l++) {
      rv[l] = vf[l] ? norm(vd[l][vf[l][k * n + c]]) : 0;
      hz[l] = hf[l] ? hd[l][hf[l][k * n + c]] : hs[l];
    }
    let l = 0;
    const zs0 = phase ? Dz[zsF[k * N + Math.min(G.ny - 1, Math.floor(c / RW) * rs) * G.nx + Math.min(G.nx - 1, (c % RW) * rs)]] : 0;
    for (let b = 0; b < NZB; b++) {
      const z = (b + 0.5) / NZB * top;
      while (l < nl - 2 && z > hz[l + 1]) l++;
      let v;
      if (z <= hz[0]) v = rv[0];
      else if (z >= hz[nl - 1]) v = rv[nl - 1] * Math.max(0, 1 - (z - hz[nl - 1]) / 600); // fades out above the top level
      else { const f = (z - hz[l]) / Math.max(1, hz[l + 1] - hz[l]); v = rv[l] + f * (rv[l + 1] - rv[l]); }
      d[2 * (b * n + c)] = Math.round(Math.min(1, Math.max(0, v)) * 255);
      if (phase) { const T = -6.5 * (z - zs0) / 1000, x = Math.min(1, Math.max(0, (T + 40) / 35)); d[2 * (b * n + c) + 1] = Math.round(x * x * (3 - 2 * x) * 255); }
      else d[2 * (b * n + c) + 1] = 255;
    }
  }
  const t = new THREE.Data3DTexture(d, RW, RH, NZB);
  t.format = THREE.RGFormat; t.type = THREE.UnsignedByteType;
  t.minFilter = t.magFilter = THREE.LinearFilter; t.unpackAlignment = 1; t.needsUpdate = true;
  volCache.set(id, t);
  // GPU memory: only the frames in use stay resident (the two around the hour and the next one)
  while (volCache.size > 3) { const [key, old] = volCache.entries().next().value; old.dispose(); volCache.delete(key); }
  return t;
}
function dropVolumes() { for (const t of volCache.values()) t.dispose(); volCache.clear(); }
const BANDS = { all: [0, 25], low: [0, 3.0], mid: [3.0, 7.0], high: [7.0, 25] };

// sun at the displayed time over the view centre, in scene axes (x east along the rows, z south, y up), unexaggerated
function updateSun(ms) {
  const [lat, lon] = REG ? latlonOf(xOfI((REG.i0 + REG.i1) / 2), zOfJ((REG.j0 + REG.j1) / 2)) : [0, 0];
  const real = $("night").checked; // "Day and night" off: a fixed daylight sun (the terrain's usual light), as before
  let [el, az] = C.sunPosition(ms, lat, lon);
  if (real) {
    const r = Math.PI / 180, E = Math.cos(el * r) * Math.sin(az * r), Nn = Math.cos(el * r) * Math.cos(az * r), U = Math.sin(el * r);
    const al = G.type === "ll" ? 0 : GR.north(lon), gx = E * Math.cos(al) + Nn * Math.sin(al), gy = -E * Math.sin(al) + Nn * Math.cos(al);
    SUN.dir.set(gx, U, -gy).normalize();
  } else { SUN.dir.copy(LIGHT); el = Math.asin(LIGHT.y) * 180 / Math.PI; }
  SUN.el = el; SUN.az = az;
  // light colour and strength: white by day, warm near the horizon, fading through civil twilight, none at night
  const day = THREE.MathUtils.smoothstep(el, -4, 6), warm = 1 - THREE.MathUtils.smoothstep(el, 2, 18);
  const sunCol = new THREE.Color(1, 1 - 0.28 * warm, 1 - 0.55 * warm);
  // ambient: sky light by day, a moonlit grey-blue at night so that the cloud stays readable
  const amb = new THREE.Color().setRGB(0.30 + 0.07 * day, 0.33 + 0.07 * day, 0.43 + 0.04 * day);
  if (cloudMesh) {
    const u = cloudMesh.material.uniforms;
    u.uDay.value = day; u.uSunCol.value.copy(sunCol); u.uAmb.value.copy(amb);
  }
  eachCloudMat((u) => u.uSun.value.copy(SUN.dir));
  if (terrainMesh) {
    // terrain hillshade: the sun by day, the fixed light kept at night (dimmed) so that the relief and overlays stay legible
    const tu = terrainMesh.material.uniforms, d = THREE.MathUtils.smoothstep(el, 0, 10);
    if (!real) { tu.uLight.value.copy(LIGHT); tu.uDayLight.value = 1; tu.uSunUp.value = 1; }
    else tu.uLight.value.copy(LIGHT).lerp(new THREE.Vector3(SUN.dir.x, Math.max(SUN.dir.y, 0.15), SUN.dir.z).normalize(), d).normalize();
    if (real) { tu.uDayLight.value = 0.62 + 0.38 * day; tu.uSunUp.value = THREE.MathUtils.smoothstep(el, 0, 8); }
  }
  if ($("sunV")) $("sunV").textContent = real ? `sun ${Math.round(el)}° ${el > 0 ? `from ${C.compass8(az)}` : "(below the horizon)"}` : "fixed daylight (Day and night off)";
}

function updateClouds(h) {
  const SRC = csrc();
  const vol = QUAL !== "off" && $("clouds").checked && RLEV.some((p) => has(SRC + p));
  if (terrainMesh) terrainMesh.material.uniforms.uCover.value = (QUAL === "off" && $("clouds").checked && has("cc")) ? 1 : 0;
  $("cloudOpts").hidden = !$("clouds").checked;
  $("volOpts").hidden = !vol;
  if (!cloudMesh) return;
  cloudMesh.visible = vol;
  if (!vol) { if (terrainMesh) terrainMesh.material.uniforms.uShadowOn.value = 0; return; }
  const S = R.S, k = Math.min(Math.floor(h / S), R.nt - 2), t = TIERS[QUAL];
  const va = volume(k), vb = volume(k + 1);
  if (k + 2 < R.nt && !moving) setTimeout(() => R && volume(Math.min(k + 2, R.nt - 1)), 0); // prefetch the next frame
  const det = $("orig").checked ? 0 : Number($("cdet").value) * (t.detail || $("cdetOn").checked ? 1 : 0);
  eachCloudMat((u) => {
    u.uVolA.value = va; u.uVolB.value = vb; u.uMix.value = h / S - k;
    u.uThr.value = Number($("cthr").value) / 75; u.uBand.value.set(...BANDS[$("clev").value]);
    u.uSrc.value = SRC === "c" ? 2 : SRC === "w" ? 1 : 0; u.uDetail.value = det; u.uDens.value = Number($("cden").value);
  });
  cloudMesh.material.uniforms.uShadowN.value = $("cself").checked ? t.shadow : 0;
  cloudMesh.material.uniforms.uFine.value = $("orig").checked ? 0 : Number($("cfine").value);
  cloudMesh.material.uniforms.uSee.value = Number($("csee").value);
  $("cfineV").textContent = Math.round(Number($("cfine").value) * 100) + " %"; $("cseeV").textContent = Math.round(Number($("csee").value) * 100) + " %";
  $("cthrV").textContent = `${$("cthr").value} %`;
  $("cdetV").textContent = det ? Math.round(det * 100) + " %" : "off";
  shadowKey = "";
}

// terrain cloud shadows: recomputed when the frame blend, the sun, the exaggeration or the region changes
function updateTerrainShadow() {
  if (!terrainMesh) return;
  const tu = terrainMesh.material.uniforms, t = TIERS[QUAL];
  const on = !!(cloudMesh && cloudMesh.visible && t && t.tshadow && $("tshadow").checked && SUN.el > -2);
  tu.uShadowOn.value = on ? 1 : 0;
  if (!on) return;
  const u = shadowScene.children[0].material.uniforms;
  const key = [u.uVolA.value?.id, u.uVolB.value?.id, u.uMix.value.toFixed(2), SUN.dir.toArray().map((v) => v.toFixed(3)), u.uExag.value, REG.id, u.uDetail.value, u.uThr.value, u.uDens.value, t.tshadow].join("|");
  if (key === shadowKey) return;
  shadowKey = key;
  if (!shadowRT || shadowRT.width !== t.tshadow) {
    shadowRT?.dispose();
    const ar = (u.uBMax.value.z - u.uBMin.value.z) / Math.max(1, u.uBMax.value.x - u.uBMin.value.x);
    shadowRT = new THREE.WebGLRenderTarget(t.tshadow, Math.max(32, Math.round(t.tshadow * ar)), { type: THREE.UnsignedByteType, depthBuffer: false });
    shadowRT.texture.minFilter = shadowRT.texture.magFilter = THREE.LinearFilter;
  }
  renderer.setRenderTarget(shadowRT);
  renderer.render(shadowScene, shadowCam);
  renderer.setRenderTarget(null);
  tu.uShadow.value = shadowRT.texture;
  tu.uShadowBox.value.set(u.uBMin.value.x, u.uBMin.value.z, u.uBMax.value.x, u.uBMax.value.z);
}

// quality: Auto picks a tier from the device and steps down when frames stay slow; Off = cloud-cover layer
function setQuality(mode) {
  QMODE = mode;
  QUAL = mode === "auto" ? AUTO0 : mode;
  if (!cloudMesh && QUAL !== "off") QUAL = "off";
  perf.slow = 0;
  $("quality").value = mode;
  $("cdetRow").hidden = !TIERS[QUAL] || TIERS[QUAL].detail;
  $("tshadowRow").hidden = !TIERS[QUAL] || !TIERS[QUAL].tshadow;
  resizeCloudRT();
  if (R) updateClouds(hour);
  showPerf();
}
function trackPerf(dt) {
  perf.ema = 0.92 * perf.ema + 0.08 * dt * 1000;
  if (QMODE !== "auto" || QUAL === "off" || !cloudMesh?.visible) return;
  perf.slow = perf.ema > (moving ? 55 : 42) ? perf.slow + dt : Math.max(0, perf.slow - dt * 0.5);
  if (perf.slow > 2.5) {
    const order = ["high", "medium", "low", "off"], nx = order[order.indexOf(QUAL) + 1];
    QUAL = nx; perf.slow = 0; perf.ema = 20;
    $("cdetRow").hidden = !TIERS[QUAL] || TIERS[QUAL].detail;
    $("tshadowRow").hidden = !TIERS[QUAL] || !TIERS[QUAL].tshadow;
    resizeCloudRT();
    if (R) updateClouds(hour);
    toast(QUAL === "off" ? "Volumetric clouds paused (too slow here): cloud cover shown instead" : `Cloud quality lowered to ${QUAL} for smoother motion`);
  }
}
function showPerf() {
  if (!$("perf").hidden) $("perf").textContent = `${perf.ema.toFixed(1)} ms/frame · clouds ${QUAL}${QMODE === "auto" ? " (auto)" : ""}${moving ? " · moving" : ""}`
    + (cloudRT ? ` · ${cloudRT.width}×${cloudRT.height}` : "");
}

// ---------- data ----------
const cv = document.createElement("canvas"), cx2 = cv.getContext("2d", { willReadFrequently: true });
async function fetchAgain(url) {  // a run is hundreds of files: a busy server (429, 5xx) or a lost connection is tried again, after 0.5, 1, 2 and 4 s
  for (let n = 0; ; n++) {
    let r = null, err = null;
    try { r = await fetch(url); } catch (e) { err = e; }
    if (r && r.ok) return r;
    if (n >= 4 || (r && r.status < 500 && r.status !== 429)) throw err || Error(`${url}: ${r.status}`);
    await new Promise((f) => setTimeout(f, 500 * 2 ** n));
  }
}
async function loadPixels(url) {
  const r = await fetchAgain(url);
  const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  if (cv.width !== bmp.width || cv.height !== bmp.height) { cv.width = bmp.width; cv.height = bmp.height; }
  cx2.drawImage(bmp, 0, 0);
  const d = cx2.getImageData(0, 0, bmp.width, bmp.height).data;
  bmp.close?.();
  return { w: cv.width, h: cv.height, rgba: d };
}

async function loadRun(md, rn, progress, onReady) {  // onReady(out) each time more frames are complete from the start
  const id = md.id + "/" + rn.key;
  if (runCache.has(id)) return runCache.get(id);
  const p = (async () => {
    const out = { mid: md.id, key: rn.key, nt: rn.nt, S: rn.step, fields: {} };
    const jobs = [], FL = rn.fields || md.fields; // a run may have fewer fields than its model (older runs)
    for (const f of FL) out.fields[f] = new Uint8Array(rn.nt * (isRh(f) ? RW * RH : N));
    for (let k = 0; k < rn.nt; k++) for (const f of FL) jobs.push([f, k]);  // in time order: the page plays while the rest loads
    const cnt = new Uint8Array(rn.nt); out.ready = 0;
    let done = 0, next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const [f, k] = jobs[next++];
        const im = await loadPixels(`${DATA}${md.id}/${rn.key}/${f}_${String(k).padStart(2, "0")}.webp`);
        const n = isRh(f) ? RW * RH : N, a = out.fields[f], o = k * n;
        if (im.w * im.h !== n) throw Error(`${f}: ${im.w} x ${im.h} pixels, expected ${n}`);
        for (let q = 0; q < n; q++) a[o + q] = im.rgba[4 * q];
        done++; cnt[k]++;
        const r0 = out.ready;
        while (out.ready < rn.nt && cnt[out.ready] === FL.length) out.ready++;
        if (onReady && out.ready > r0) onReady(out);
        if (progress) progress(done, jobs.length);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    return out;
  })();
  runCache.set(id, p);
  p.catch(() => runCache.delete(id));
  if (runCache.size > 3) runCache.delete(runCache.keys().next().value);
  return p;
}

// value of field f at frame k, cell c (NaN when the model has no such field)
const fv = (f, k, c) => (R && R.fields[f] && (!COVER || COVER[c]) ? DEC[f][R.fields[f][k * N + c]] : NaN);
const has = (f) => !!(R && R.fields[f]);
// hourly values at cell c, hour h
function at(f, c, h) {
  if (!has(f)) return NaN;
  const a = (k) => fv(f, k, c);
  if (f === "pr") return C.hourlyPr(a, R.nt, R.S, h);
  if (f === "sn") { if (h <= 0) return 0; const k = Math.min(Math.ceil(h / R.S), R.nt - 1); return C.hourlyPr((q) => fv("pr", q, c), R.nt, R.S, h) * fv("ss", k, c); }
  if (f === "t" || f === "td" || f === "zs") return C.pchipAt(a, R.nt, R.S, h);
  return C.linAt(a, R.nt, R.S, h);
}

// lying snow of the hour (fields sw, sl of build3d.py snow_fields): the frame pair blended; a snowline only where both
// frames have one of the same kind, else the nearer frame's
function fillSnow(k, w) {
  const on = has("sw") && has("sl") && (!$("lsnow") || $("lsnow").checked);
  terrainMesh.material.uniforms.uLsOn.value = on ? 1 : 0;
  if ($("lsnowRow")) $("lsnowRow").hidden = !(has("sw") && has("sl"));
  if (!on) return;
  const sw = R.fields.sw, sl = R.fields.sl, Ds = DEC.sw, Dl = DEC.sl, o0 = k * N, o1 = (k + 1) * N;
  for (let c = 0; c < N; c++) {
    const s = (1 - w) * Ds[sw[o0 + c]] + w * Ds[sw[o1 + c]];
    lsData[4 * c] = Math.round(Math.min(1, s / 20) * 255);
    const a = Dl[sl[o0 + c]], b = Dl[sl[o1 + c]], va = a > -5900, vb = b > -5900;
    let z = NaN;
    if (va && vb && (a > 0) === (b > 0)) z = (1 - w) * a + w * b; else if (w < 0.5 ? va : vb) z = w < 0.5 ? a : b;
    if (Number.isFinite(z)) {
      lsData[4 * c + 1] = Math.round(Math.min(6000, Math.abs(z)) / 6000 * 255); lsData[4 * c + 2] = 255; lsData[4 * c + 3] = z > 0 ? 255 : 0;
    } else lsData[4 * c + 1] = lsData[4 * c + 2] = lsData[4 * c + 3] = 0;
  }
  lsTex.needsUpdate = true;
}

// whole-grid fields of the displayed time (fractional hours): CO2 and its anomalies, wind for the trails
const leadText = (h) => { const m = Math.round(h * 60); return `+${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`; };
function showHour() {
  if (!R) return;
  const S = R.S, nt = R.nt, h = hour;
  const k = Math.max(0, Math.min(Math.floor(h / S + 1e-6), nt - 2)), w = Math.min(1, Math.max(0, h / S - k));
  const u = R.fields.u, v = R.fields.v, co = R.fields[GQ.s], xc = R.fields[GQ.x], Du = DEC.u, Dv = DEC.v, Dc = DEC[GQ.s], Dx = DEC[GQ.x];
  uField = uField && uField.length === N ? uField : new Float32Array(N);
  vField = vField && vField.length === N ? vField : new Float32Array(N);
  co2F = co2F && co2F.length === N ? co2F : new Float32Array(N);
  xcF = xcF && xcF.length === N ? xcF : new Float32Array(N);
  const o0 = k * N, o1 = (k + 1) * N;
  let sc = 0, sx = 0, n = 0;
  for (let c = 0; c < N; c++) {
    if (COVER && !COVER[c]) { uField[c] = vField[c] = co2F[c] = xcF[c] = NaN; continue; }
    uField[c] = (1 - w) * Du[u[o0 + c]] + w * Du[u[o1 + c]];
    vField[c] = (1 - w) * Dv[v[o0 + c]] + w * Dv[v[o1 + c]];
    co2F[c] = (1 - w) * Dc[co[o0 + c]] + w * Dc[co[o1 + c]];
    xcF[c] = (1 - w) * Dx[xc[o0 + c]] + w * Dx[xc[o1 + c]];
    sc += co2F[c]; sx += xcF[c]; n++;
  }
  MEAN.co2 = sc / n; MEAN.xc = sx / n;
  const refX = OCO ? (OCO.ref = OCO.pts.reduce((a, q) => a + xcF[q[2]], 0) / OCO.pts.length) : MEAN.xc;  // OCO-2 view: anomalies from the mean of its cells
  const by = (x) => Math.max(0, Math.min(255, Math.round((x * 0.5 + 0.5) * 255)));
  for (let c = 0; c < N; c++) {
    if (co2F[c] !== co2F[c]) { wxData[4 * c + 3] = 0; wx2Data[4 * c + 1] = 0; continue; }
    wxData[4 * c] = by((co2F[c] - MEAN.co2) / AN.co2);
    wxData[4 * c + 1] = by((xcF[c] - refX) / AN.xc);
    wxData[4 * c + 3] = 255;
    wx2Data[4 * c + 1] = Math.min(255, Math.round(Math.hypot(uField[c], vField[c]) / 50 * 255));
  }
  wx2Tex.needsUpdate = true;
  wxTex.needsUpdate = true;
  updateSun(run.t0 * 1000 + h * 3600000);
  terrainMesh.material.uniforms.uHaveWx.value = 1;
  const t = run.t0 * 1000 + h * 3600000;
  $("now").disabled = true;
  $("when").textContent = FMT.format(new Date(t)) + " " + zoneName(t);
  setClock(t, h + (run.off || 0));
  ocoColours();
  $("lead").textContent = OCO ? `OCO-2 pass, ${OCO.from}–${OCO.to} UTC · squares: measured, map: ${model.name}` : SAT ? `CO2M overpass, about noon · ${SAT.sw ? `${Math.round(100 * SAT.sw.seen)} % of the domain measured in this pass` : `${Math.round(100 * SAT.clear)} % of the domain cloud-free`}` : `${leadText(h + (run.off || 0))} · ${model.name}`;
  $("legMean").textContent = `domain mean ${MEAN.co2.toFixed(GQ.d[0])} ${GQ.unit} near the surface, ${MEAN.xc.toFixed(GQ.d[1])} ${GQ.unit} column`;
  $("hour").value = h;
  $("prev").disabled = h <= 0;
  $("next").disabled = h >= HMAX;
  if (!playing || (performance.now() - (showHour.info || 0)) > 250) { showHour.info = performance.now(); updateInfo(); }
  if (!$("mg").hidden && !playing) drawMeteogram();
}

let FMT, HFMT, DFMT, ZFMT, CFMT, mslField = null, allF = new Set(), MFMT;
// 3 x 3 box smoothing in place (edges: the available neighbours)
const smTmp = { a: null };
function smooth(a, nx, ny) {
  const b = smTmp.a && smTmp.a.length === a.length ? smTmp.a : (smTmp.a = new Float32Array(a.length));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let s = 0, n = 0;
    for (let dj = -1; dj <= 1; dj++) { const jj = j + dj; if (jj < 0 || jj >= ny) continue;
      for (let di = -1; di <= 1; di++) { const ii = i + di; if (ii < 0 || ii >= nx) continue; const v = a[jj * nx + ii]; if (Number.isFinite(v)) { s += v; n++; } } }
    b[j * nx + i] = n ? s / n : NaN;
  }
  a.set(b);
}
function zoneName(t) {
  if (M.tz === "UTC") return "UTC";
  const z = ZFMT.formatToParts(new Date(t)).find((p) => p.type === "timeZoneName")?.value || "";
  return (M.zones || {})[z] || z;
}
function FMTUTC(ms) { const d = new Date(ms); return `${d.getUTCDate()} ${d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" })} ${String(d.getUTCHours()).padStart(2, "0")} UTC`; }

async function selectRun() {
  model = M.models.find((m) => m.id === $("model").value);
  run = model.runs.find((r) => r.key === $("run").value) || model.runs[0];
  satOff(); ocoOff(); $("co2m").hidden = !run.sat; $("oco2").hidden = !run.oco;
  const want = GAS; gasNow("co2"); gasJob++;  // CO2 while the run loads, then the gas shown before, when this run has it
  const has4 = (run.gases || []).length > 1; $("gasRow").hidden = !has4;
  for (const b of $("gases").children) b.hidden = !(run.gases || ["co2"]).includes(b.dataset.g);
  runNote();
  const head = issued();
  const mine = run, say = (t) => { if (run === mine) status(t); };  // a run chosen before must not write over this one's message
  say(head + "Loading…");
  try {
    let first = true;
    const show = (r) => {  // called as frames arrive (from the start) and once all are in
      if (r.mid !== model.id || r.key !== run.key) return;
      R = r;
      if (first) { dropVolumes(); first = false; }
      HMAX = Math.max(0, ((r.ready ?? r.nt) - 1) * r.S);
      $("hour").max = HMAX;
      $("hour").step = "any";
      $("t0").textContent = model.kind === "analysis" ? DFMT.format(new Date(run.t0 * 1000)) : leadText(run.off || 0).replace(" 00 min", "");
      $("t1").textContent = model.kind === "analysis" ? DFMT.format(new Date((run.t0 + HMAX * 3600) * 1000)) : leadText(HMAX + (run.off || 0)).replace(" 00 min", "");
      $("interp").textContent = `frames every ${Math.round(r.S * 60)} min, interpolated in time`;
      hour = Math.min(hour, HMAX);
      showHour();
    };
    RUNLOAD = loadRun(model, run, (d, n) => say(d < n ? `${head}Loading ${Math.round(100 * d / n)} % (playable while it loads)` : ""), show);
    const r = await RUNLOAD;
    say("");
    show(r);
    if (run === mine && want !== "co2" && has4 && GAS === "co2") await setGas(want);
  } catch (e) { say("Could not load the data: " + e.message); }
}

// ---------- the gas shown: CO2 comes with the run, the others when they are first chosen ----------
function gasNow(g) {
  GAS = g; GQ = GASES[g]; [AN.co2, AN.xc] = RANGE[g];
  const sup = (id, k) => { $(id).replaceChildren(...GQ.an[k].map((v) => new Option(`± ${v} ${GQ.unit}`, v))); $(id).value = String(RANGE[g][k]); };
  sup("anCo2", 0); sup("anXc", 1);
  $("tCo2").textContent = `${GQ.name} near the surface`; $("tXc").textContent = `Column ${GQ.name} (X${GQ.name})`;
  for (const e of document.querySelectorAll(".gunit")) e.textContent = GQ.unit;
  for (const e of document.querySelectorAll(".gname")) e.textContent = GQ.name;
  $("c2lo").textContent = $("xclo").textContent = "−"; $("c2lo").textContent += AN.co2; $("c2hi").textContent = "+" + AN.co2; $("xclo").textContent += AN.xc; $("xchi").textContent = "+" + AN.xc;
  for (const b of $("gases").children) b.classList.toggle("on", b.dataset.g === g);
  const m = $("modes").children; if (m.length) { m[0].textContent = MODES[0].replace("CO2", GQ.name); m[1].textContent = MODES[1].replace("CO2", GQ.name); }
}
async function loadGas(g, job) {  // the fields of a gas into the run -> true when they are there and job is still the current one
  const r = R, rn = run, q = GASES[g];
  if (g === "co2") return job === gasJob;
  if (!r) return false;
  try {
    if (!r.fields[q.s] || !r.fields[q.x]) {
      const f2 = [q.s, q.x], got = f2.map(() => new Uint8Array(rn.nt * N)), jobs = [];
      for (let k = 0; k < rn.nt; k++) for (const i of [0, 1]) jobs.push([i, k]);
      let next = 0, done = 0, bad = false;
      const worker = async () => {
        while (next < jobs.length && job === gasJob && !bad) {
          const [i, k] = jobs[next++];
          let im; try { im = await loadPixels(`${DATA}${model.id}/${rn.key}/${f2[i]}_${String(k).padStart(2, "0")}.webp`); } catch (e) { bad = true; throw e; }
          if (bad) return;
          if (im.w * im.h !== N) throw Error(`${f2[i]}: ${im.w} x ${im.h} pixels, expected ${N}`);
          for (let c = 0, o = k * N; c < N; c++) got[i][o + c] = im.rgba[4 * c];
          done++; if (job === gasJob) status(`Loading ${q.name} ${Math.round(100 * done / jobs.length)} %`);
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      if (job !== gasJob) return false;
      if (PHONE) for (const o in GASES) if (o !== "co2" && o !== GAS) { delete r.fields[GASES[o].s]; delete r.fields[GASES[o].x]; }  // memory: only the gas shown and the new one
      r.fields[q.s] = got[0]; r.fields[q.x] = got[1];
    }
  } catch (e) { if (job === gasJob) status(""), toast(`${q.name}: ` + e.message); return false; }
  return job === gasJob && run === rn;
}
async function setGas(g) {
  if (!GASES[g] || !run || !(run.gases || ["co2"]).includes(g)) return false;
  const job = ++gasJob, q = GASES[g];
  if (g === GAS) { status(""); return true; }
  if (g !== "co2") { satOff(); ocoOff(); }
  if (!await loadGas(g, job)) return false;
  if (g !== "co2") for (const f of [q.s, q.x]) DEC[f] = C.decoder(run.enc[f]);  // each run has its own ranges for these
  status("");
  gasNow(g);
  if (PHONE) for (const o in GASES) if (o !== "co2" && o !== g) { delete R.fields[GASES[o].s]; delete R.fields[GASES[o].x]; }
  showHour();
  return true;
}
function runNote() { $("runNote").textContent = run.note || ""; $("runNote").hidden = !run.note; }  // a remark on the chosen forecast (meta.json)
const startMs = () => (run.t0 - 3600 * (run.off || 0)) * 1000;
// "Forecast for the next 3 days issued on <start, local time> (<UTC>)", shown while a forecast run loads
function issued() {
  if (model.kind === "analysis" || matchMedia("(max-width:760px)").matches) return "";  // phones: one short line, the date is above it
  const h = Math.round((run.nt - 1) * run.step + (run.off || 0)), t = startMs(); // rounded: 4-min frames end at +23.93 h
  const span = h % 24 ? `${h} hours` : h === 24 ? "day" : `${h / 24} days`;
  return `Forecast for the next ${span} issued on ${FMT.format(new Date(t))} ${zoneName(t)} (${FMTUTC(t)})\n`;
}
function status(t) { const e = $("status"); e.textContent = t; e.style.display = t ? "block" : "none"; e.style.whiteSpace = "pre-line"; e.style.textAlign = "center"; placeStatus(); }
function placeStatus() {  // phones: below the title bar and the map time, not behind them
  const e = $("status"), i = $("intro").getBoundingClientRect(), k = $("clock").getBoundingClientRect(), narrow = matchMedia("(max-width:760px)").matches;
  e.style.top = narrow ? Math.max(i.height && !$("intro").classList.contains("open") ? i.bottom : 0, k.height ? k.bottom : 0) + 8 + "px" : "";
  const r = e.getBoundingClientRect(); if (!narrow && r.width && k.width && r.right > k.left && r.left < k.right && r.top < k.bottom) e.style.top = k.bottom + 8 + "px";  // small windows: not under the clock
}

// ---------- inspect, marker and meteogram ----------
let selected = null, marker = null;
function placeMarker() {
  if (marker) { scene.remove(marker); marker.traverse((o) => o.geometry?.dispose()); marker.userData.mat.dispose(); marker = null; }
  if (!selected) return;
  const y = terrainAt(selected.x, selected.z) / 1000 * exag();
  // a pin of unit size, scaled with the camera distance every frame (constant size on screen), drawn over the buildings:
  // a pulsing ring on the ground, a thin stem and a round head
  const mat = new THREE.MeshBasicMaterial({ color: 0xf0b44c, depthTest: false, transparent: true, opacity: 0.95 });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.7, 1, 40).rotateX(-Math.PI / 2), mat);
  const parts = [ring, new THREE.Mesh(new THREE.CircleGeometry(0.18, 20).rotateX(-Math.PI / 2), mat),
    new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.2, 6).translate(0, 1.1, 0), mat), new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 12).translate(0, 2.2, 0), mat)];
  marker = new THREE.Group();
  for (const o of parts) { o.renderOrder = 10; marker.add(o); }
  marker.userData = { ring, mat };
  marker.position.set(selected.x, (Number.isFinite(y) ? y : 0) + 0.002, selected.z);
  scene.add(marker);
}

function select(x, z) {
  const c = cellAt(x, z);
  if (!c) return;
  const [lat, lon] = latlonOf(x, z);
  selected = { x, z, j: c[0], i: c[1], c: c[0] * G.nx + c[1], lat, lon };
  placeMarker();
  updateInfo();
  if (!$("mg").hidden) drawMeteogram();
}

const f1 = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "–");
const llText = (lat, lon, d = 2) => `${Math.abs(lat).toFixed(d)}°${lat < 0 ? "S" : "N"} ${Math.abs(lon).toFixed(d)}°${lon < 0 ? "W" : "E"}`;
function updateInfo() {
  if (!selected || !R) return;
  const { c, lat, lon } = selected, h = hour;
  const co = co2F ? co2F[c] : NaN, x = xcF ? xcF[c] : NaN;
  const [kmh, dir] = C.windOf(uField ? uField[c] : NaN, vField ? vField[c] : NaN);
  const z = terrainAt(selected.x, selected.z), sg = (v, d) => (v >= 0 ? "+" : "") + f1(v, d);
  $("info").innerHTML = `<b>${C.nearTown(TOWNS, lat, lon)}</b><br><span class="k">${llText(lat, lon)} · terrain ${Math.round(z)} m</span><br>`
    + `${GQ.name} near the surface <b>${f1(co, GQ.d[0])} ${GQ.unit}</b> (${sg(co - MEAN.co2, GQ.d[0])} on the domain)<br>`
    + (SAT && SAT.sw && !inSwath(SAT.sw.v, selected.x, selected.z) ? "Column CO2: <b>outside this satellite pass</b><br>" : SAT && SAT.m[c] > SAT.cld * 255 ? `Column CO2: <b>hidden by cloud</b> (cover ${Math.round(SAT.m[c] / 2.55)} %)<br>` : `Column ${GQ.name} (X${GQ.name}) <b>${f1(x, GQ.d[1])} ${GQ.unit}</b> (${sg(x - MEAN.xc, GQ.d[1])})<br>`)
    + ocoInfo()
    + `Wind <b>${C.compass16(dir)} ${Math.round(kmh)} km/h</b> (lowest model level)<br>`
    + `<div class="row" style="margin-top:6px"><button id="openMg">${GQ.name} here over time</button><button id="orbitHere">Orbit here</button></div>`;
  $("openMg").onclick = () => { $("mg").hidden = false; drawMeteogram(); };
  $("orbitHere").onclick = () => startOrbit(selected.x, selected.z, C.nearTown(TOWNS, lat, lon));
}

function showTextForecast() {}
function drawMeteogram() { // CO2, XCO2 and wind at the selected cell, at every frame
  if (!selected || !R) return;
  const { c, lat, lon } = selected, nt = R.ready ?? R.nt, S = R.S, t0 = run.t0 * 1000;  // the frames loaded so far
  const val = (f, k) => (COVER && !COVER[c] ? NaN : DEC[f][R.fields[f][k * N + c]]);
  const s = { co2: [], xc: [], kmh: [] };
  for (let k = 0; k < nt; k++) { s.co2.push(val(GQ.s, k)); s.xc.push(val(GQ.x, k)); s.kmh.push(C.windOf(val("u", k), val("v", k))[0]); }
  const z = terrainAt(selected.x, selected.z);
  $("mgPlace").textContent = C.nearTown(TOWNS, lat, lon);
  $("mgSub").textContent = `${llText(lat, lon, 3)} · terrain ${Math.round(z)} m · ${model.name}, start ${FMTUTC(startMs())}`;
  $("mgNote").textContent = `Values of the model cell at every frame (${Math.round(S * 60)} min). Shading: sun below the horizon. Click a chart to choose the time.`;
  const X0 = 52, XW = 790, x = (h) => X0 + h / HMAX * XW;
  const panels = [
    { title: `${GQ.name} at the lowest model level (10 m) · ${GQ.unit}`, lines: [[s.co2, "#e4572e"]] },
    { title: `Column-mean ${GQ.name} (X${GQ.name}) · ${GQ.unit}`, lines: [[s.xc, "#f0b44c"]] },
    { title: "Wind at the lowest model level · km/h", lines: [[s.kmh, "#f2d16b"]], zero: true },
  ];
  let html = "";
  for (const P of panels) {
    const fin = P.lines.flatMap((l) => l[0]).filter(Number.isFinite);
    let lo = P.zero ? 0 : Math.min(...fin), hi = Math.max(...fin, lo + (P.zero ? 1 : 0.1));
    const st = C.niceStep(hi - lo);
    lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st;
    if (hi <= lo) hi = lo + st;
    const y = (v) => 128 - (v - lo) / (hi - lo) * 96;
    let g = `<svg class="ch" viewBox="0 0 860 150"><text x="${X0}" y="16" fill="#dfe8ee" font-size="12">${P.title}</text>`;
    for (let h = 0; h < HMAX; h += 0.25) if (C.sunElevation(t0 + (h + 0.125) * 3600000, lat, lon) < 0) g += `<rect x="${x(h)}" y="32" width="${x(h + 0.25) - x(h) + 0.3}" height="96" fill="#9fb3c8" opacity=".1"/>`;
    for (let v = lo; v <= hi + 1e-9; v += st) g += `<path d="M${X0} ${y(v)}H${X0 + XW}" stroke="#9fb3c8" opacity=".18"/><text x="${X0 - 6}" y="${y(v) + 4}" fill="#9fb0bd" font-size="10" text-anchor="end">${+v.toFixed(2)}</text>`;
    for (let h = 0; h <= HMAX + 1e-9; h++) {
      const hr = Number(HFMT.format(new Date(t0 + h * 3600000)));
      if (hr % 3 === 0) g += `<path d="M${x(h)} 32V132" stroke="#9fb3c8" opacity="${hr === 0 ? 0.45 : 0.15}"/><text x="${x(h)}" y="144" fill="#9fb0bd" font-size="10" text-anchor="middle">${String(hr).padStart(2, "0")}</text>`;
    }
    for (const [arr, col] of P.lines) {
      let d = "", pen = false;
      arr.forEach((v, k) => { if (Number.isFinite(v)) { d += `${pen ? "L" : "M"}${x(k * S).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; } else pen = false; });
      if (d) g += `<path d="${d}" fill="none" stroke="${col}" stroke-width="2"/>`;
    }
    g += `<path d="M${x(hour)} 30V132" stroke="#f0b44c" stroke-width="1.5"/></svg>`;
    html += g;
  }
  $("mgCharts").innerHTML = html;
  for (const el of $("mgCharts").querySelectorAll("svg")) {
    el.onclick = (ev) => { const r = el.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width * 860; setHour((px - X0) / XW * HMAX); };
  }
}

// movable meteogram panel
{
  let drag = null;
  $("mgHead").addEventListener("pointerdown", (e) => {
    if (e.target.id === "mgClose") return;
    const r = $("mg").getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    $("mgHead").setPointerCapture(e.pointerId);
  });
  $("mgHead").addEventListener("pointermove", (e) => {
    if (!drag) return;
    const el = $("mg");
    el.style.left = Math.max(0, Math.min(innerWidth - 80, e.clientX - drag.dx)) + "px";
    el.style.top = Math.max(0, Math.min(innerHeight - 40, e.clientY - drag.dy)) + "px";
    el.style.bottom = "auto";
  });
  $("mgHead").addEventListener("pointerup", () => { drag = null; });
  $("mgClose").onclick = () => { $("mg").hidden = true; };
}

// ---------- picking ----------
const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
function pick(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  ptr.set((ev.clientX - r.left) / r.width * 2 - 1, -(ev.clientY - r.top) / r.height * 2 + 1);
  ray.setFromCamera(ptr, camera);
  const hit = ray.intersectObject(terrainMesh, false)[0];
  return hit ? hit.point : null;
}
let downAt = null;
renderer.domElement.addEventListener("pointerdown", (e) => { downAt = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener("pointerup", (e) => {
  if (downAt && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 5) { const p = pick(e); if (p) select(p.x, p.z); }
  downAt = null;
});
renderer.domElement.addEventListener("dblclick", (e) => { const p = pick(e); if (p) flyTo(p.clone(), camera.position.distanceTo(controls.target) * 0.55); });

// ---------- regions and camera ----------
let fly = null;
function flyTo(target, dist, dir, dur) {
  homeView = false;
  const d = dir || camera.position.clone().sub(controls.target).normalize();
  fly = { t: 0, dur: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.01 : (dur || 1.1), p0: camera.position.clone(), q0: controls.target.clone(), q1: target, p1: target.clone().add(d.multiplyScalar(dist)) };
}
// ---------- time label on the map (top right, beside the controls): weekday and hour large, date small, zone below ----------
function clockParts(t) {
  const P = MFMT.formatToParts(new Date(t)), part = (k) => (P.find((p) => p.type === k) || {}).value || "";
  return { date: `${part("year")} ${part("month")} ${part("day")}`, main: `${part("weekday")} ${part("hour").padStart(2, " ")} ${part("dayPeriod").toUpperCase()}`, zone: zoneName(t) };
}
function setClock(t, lead) {
  const c = clockParts(t);
  $("cDate").textContent = c.date; $("cMain").textContent = c.main; $("cZone").textContent = `${c.zone} · ${leadText(lead)}`;
  $("clock").hidden = false; placeClock();
}
function placeClock() {  // left of the control panel when it is at the top right; below the intro when they would overlap
  const el = $("clock"); if (el.hidden) return;
  let right = 16, top = 16;
  if (!document.body.classList.contains("bare")) {
    const c = $("ctrl").getBoundingClientRect(), i = $("intro").getBoundingClientRect();
    if (c.width && c.top < 120) right = innerWidth - c.left + 14;
    el.style.right = right + "px"; el.style.top = top + "px";
    const r = el.getBoundingClientRect();
    if (i.width && !$("intro").classList.contains("open") && r.left < i.right + 8 && r.top < i.bottom) top = i.bottom + 10;
  }
  el.style.right = right + "px"; el.style.top = top + "px";
  const b = document.querySelector(".site-brand.fx"), r = el.getBoundingClientRect();  // the site badge, if any
  if (b) { const q = b.getBoundingClientRect(); if (q.width && r.left < q.right && r.right > q.left && r.top < q.bottom && r.bottom > q.top) el.style.top = (q.bottom + 8) + "px"; }
  placeStatus();
}
addEventListener("resize", placeClock);
function orbitReadouts() {
  $("orbHV").textContent = `${Number($("orbH").value)} km`;
  $("orbDV").textContent = `${Number($("orbD").value)} km`;
  $("orbTV").textContent = `${Number($("orbT").value)} s`;
}
for (const id of ["orbH", "orbD", "orbT"]) $(id).addEventListener("input", orbitReadouts);
orbitReadouts();

// ---------- orbit around a place: height above sea level (km, times the terrain exaggeration; kept clear of the ground), distance (km), period (s) ----------
let orbit = null;
function orbitEye(o) {
  const e = exag(), y = Math.max(o.H ?? Number($("orbH").value), o.ground + 0.3) * e, D = o.D ?? Number($("orbD").value);
  const x = o.c.x + D * Math.sin(o.a), z = o.c.z + D * Math.cos(o.a), g = terrainAt(x, z);
  return new THREE.Vector3(x, Math.max(y, (Number.isFinite(g) ? g / 1000 : 0) * e + 0.3 * e), z);
}
function startOrbit(x, z, name, zoom, own, dur) {  // own: {H, D, T} in place of the sliders
  homeView = false;
  const g = terrainAt(x, z), ground = Number.isFinite(g) ? Math.max(0, g) / 1000 : 0, e = exag();
  const c = new THREE.Vector3(x, ground * e, z), v = camera.position.clone().sub(c);
  orbit = { c, ground, a: Math.atan2(v.x, v.z), pending: true, on: false, name, ...own };
  const eye = orbitEye(orbit);
  fly = { t: 0, dur: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.01 : dur || (zoom ? 7 : 3.5), p0: camera.position.clone(), q0: controls.target.clone(), q1: c, p1: eye, zoom };
  $("orbitBox").hidden = !!own;
  $("orbName").textContent = name || "";
  $("orbStop").textContent = "Stop orbit";
  if (!own && $("orbPlay").checked && !playing) togglePlay(true);
}
function stepOrbit(dt) {
  orbit.a += 2 * Math.PI * dt / (orbit.T ?? Number($("orbT").value));
  camera.position.copy(orbitEye(orbit));
  controls.target.copy(orbit.c);
}
// ---------- tour: fly down into an orbit of the pilot city (the 3D buildings) and back out to the whole domain ----------
// zoom-style flight: the distance changes geometrically and the view angles turn smoothly; the look-at point moves with
// the distance, so going in it reaches the city while high up and then descends, going out it climbs first
const _s0 = new THREE.Spherical(), _s1 = new THREE.Spherical(), _o = new THREE.Vector3();
function flyZoom(f, e) {
  if (!f.s0) {
    f.s0 = _s0.setFromVector3(_o.copy(f.p0).sub(f.q0)).clone(); f.s1 = _s1.setFromVector3(_o.copy(f.p1).sub(f.q1)).clone();
    f.s1.theta = f.s0.theta + ((f.s1.theta - f.s0.theta + 3 * Math.PI) % (2 * Math.PI) - Math.PI); // the short way round
  }
  let r = f.s0.radius * (f.s1.radius / f.s0.radius) ** e, phi = f.s0.phi + (f.s1.phi - f.s0.phi) * e;
  let u = Math.abs(f.s1.radius - f.s0.radius) > 1e-6 ? (r - f.s0.radius) / (f.s1.radius - f.s0.radius) : e;
  if (f.arc) { const k = Math.sin(Math.PI * e) ** 2; u = e; r += (f.arc - r) * k; phi += (0.7 - phi) * k; }  // between two cities: up to a radius of arc km, looking more from above
  controls.target.lerpVectors(f.q0, f.q1, u);
  _s0.set(r, phi, f.s0.theta + (f.s1.theta - f.s0.theta) * e);
  camera.position.copy(controls.target).add(_o.setFromSpherical(_s0));
}
const short = (s) => ({ California: "CA", "San Francisco": "SF", "Los Angeles": "LA" })[s] || (/\s/.test(s) ? s.split(/\s+/).map((w) => w[0]).join("").toUpperCase() : s);
let TOUR = null;
const TOUR_FOCUS = {};
function setupTour() {
  if (!$("tourCity")) return; // a page made before the tour buttons
  const all = M.terrain.regions[0];
  // one orbit button per city with buildings (osm3d.py areas; older indexes name a single area)
  // TOUR_FOCUS: a city button orbits that place instead of the town centre, when the domain's towns have it
  const focus = (c) => { const f = c && TOUR_FOCUS[c[0]] && TOWNS.find((t) => t[0] === TOUR_FOCUS[c[0]][0]);
    return f ? [c[0], f[1], f[2], `${f[0]} · ${TOUR_FOCUS[c[0]][1]}`] : c; };
  const cities = BLD ? (BLD.areas || [{ name: BLD.area }]).map((a) => focus(TOWNS.find((t) => t[0] === a.name))).filter(Boolean) : [];
  document.querySelectorAll(".tourMore").forEach((e) => e.remove());
  $("tourCity").hidden = $("tourAll").hidden = !cities.length;
  $("time").classList.toggle("tour2", cities.length > 1);
  if (!cities.length) return;
  TOUR = { name: cities[0][3] || cities[0][0], lat: cities[0][1], lon: cities[0][2] };
  const label = (b, c) => { b.textContent = short(c[0]) + " 🔄"; b.title = `Fly into an orbit of ${c[3] || c[0]}`; b.onclick = () => tourCity({ name: c[3] || c[0], lat: c[1], lon: c[2] }); };
  label($("tourCity"), cities[0]);
  let prev = $("tourCity");
  for (const c of cities.slice(1)) {
    const b = document.createElement("button"); b.className = "tourMore"; label(b, c); prev.after(b); prev = b;
  }
  $("tourAll").textContent = short(all.name) + " 🗺️"; $("tourAll").title = `Fly out to the whole of ${all.name}`;
}
async function tourCity(city) {
  if (city && city.name) TOUR = city;
  let [x, z] = sceneOf(TOUR.lat, TOUR.lon);
  if (!Number.isFinite(terrainAt(x, z))) { $("view").value = M.terrain.regions[0].id; await loadRegion(M.terrain.regions[0].id, true); [x, z] = sceneOf(TOUR.lat, TOUR.lon); }
  $("orbH").value = 1.5; $("orbD").value = 10; $("orbT").value = 90; orbitReadouts();
  if (!$("dem").checked) { $("dem").checked = true; $("dem").dispatchEvent(new Event("change")); }
  if ($("bld") && !$("bld").checked) { $("bld").checked = true; $("bld").dispatchEvent(new Event("change")); }
  startOrbit(x, z, TOUR.name, true);
}
// ---------- video: the forecast once for each gas over the whole domain, then the last one (NOx) over the main cities, quickly ----------
// Only the map, the time, a 3D title naming the gas (top left) and a sign are shown; recorded unless switched off. The sign, a drag or Esc stops it.
let FLY = null;  // the running video: {stop, rate: model hours per second, fade: 0..1 of the colours}
const sleep = (sec) => new Promise((r) => setTimeout(r, sec * 1000));
async function waitFly() { while (fly && FLY && !FLY.stop) await sleep(0.05); }
async function hold(sec) { const t = performance.now() + sec * 1000; while (FLY && !FLY.stop && performance.now() < t) await sleep(0.05); }
async function fade(to) {
  const from = FLY.fade, t0 = performance.now(), D = 400;
  while (FLY && !FLY.stop && performance.now() - t0 < D) { FLY.fade = from + (to - from) * (performance.now() - t0) / D; await sleep(0.02); }
  if (FLY) FLY.fade = to;
}
const VIDEO_CITIES = [["Los Angeles", 34.03, -118.2], ["Las Vegas", 36.17, -115.14], ["San Francisco", 37.72, -122.3]];
const HOP = 3.5;  // seconds of a flight between cities
function videoSign() {  // on the screen only, not in the recording; red while it records
  const e = $("vidSign"), on = !!rec; e.hidden = !FLY; e.classList.toggle("rec", on);
  e.firstElementChild.textContent = on ? "Video recording" : TITLE.g ? "Video" : "Preparing the video";
}
function stopVideo() { if (FLY && !FLY.stop) { FLY.stop = true; fly = null; togglePlay(false); } }  // at once, so that what the user starts next is left alone
async function video() {
  if (FLY) { stopVideo(); return; }
  const me = FLY = { stop: false, rate: 0, fade: 1 }, on = () => FLY === me && !me.stop;
  const wasBare = document.body.classList.contains("bare");
  $("video").textContent = "■ Stop";
  document.body.classList.add("video"); videoSign();
  try {
    if (RUNLOAD) { status("Loading the forecast for the video…"); try { await RUNLOAD; } catch (e) { return; } status(""); }
    if (!on() || !R) return;
    satOff(); ocoOff();
    const rn = run, gases = Object.keys(GASES).filter((g) => (rn.gases || ["co2"]).includes(g)), job = ++gasJob;
    if (!PHONE) for (const g of gases) if (!await loadGas(g, job) || !on()) return;  // all before the start: no waiting in between (phones: one at a time, below)
    status(""); await loadTitle();
    if (!on()) return;
    togglePlay(false); setMode(1); toggleBare(true); tourAll(2.5); await waitFly();
    const sec = Number($("vidG").value), T = Number($("vidT").value);
    for (const [k, g] of gases.entries()) {
      if (k) await fade(0);
      if (!on()) return;
      if (rec && PHONE) rec.mr.pause();  // the loading is not part of the recording
      const ok = await setGas(g);
      if (rec && rec.mr.state === "paused") rec.mr.resume();
      if (!ok || !on() || run !== rn) return;
      setHour(0); setTitle(g);
      if (!k && $("vidRec").checked && !rec) startRec(true);
      videoSign();
      await fade(1); await hold(0.8);
      me.rate = HMAX / sec; if (on()) togglePlay(true);
      while (on() && hour < HMAX - 1e-3) await sleep(0.05);
      await hold(0.8);
      if (!on()) return;
    }
    // the cities, while the forecast of the last gas plays once more
    await fade(0); if (!on()) return;
    if (GAS === "nox" && AN.xc < 2) { AN.xc = 2; setTitle(GAS); }  // wider colours: the cities are far above the domain mean
    setHour(0); me.rate = HMAX / (VIDEO_CITIES.length * (HOP + T) + 1); await fade(1);
    let prev = null;
    for (const [name, lat, lon] of VIDEO_CITIES) {
      if (!on()) return;
      const [x, z] = sceneOf(lat, lon);
      startOrbit(x, z, name, true, { H: 70, D: 110, T: 60 }, HOP);
      if (prev) fly.arc = Math.max(160, 0.6 * Math.hypot(x - prev[0], z - prev[1]));
      prev = [x, z];
      await waitFly(); await hold(T);
    }
    if (!on()) return;
    tourAll(3.5); await waitFly(); await hold(1.5);
  } finally {
    if (!me.stop) togglePlay(false);
    status(""); setTitle(null);
    if (rec && rec.video) stopRec();
    if (orbit && orbit.H) { orbit = null; $("orbitBox").hidden = true; }  // the orbit of the video, not one the user started
    FLY = null; setMode(MODE); gasNow(GAS); if (R) showHour();
    document.body.classList.remove("video"); videoSign();
    if (!wasBare) toggleBare(false);
    $("video").textContent = "Video 🎬";
  }
}
// the title: the formula in 3D letters (three.js's font), under it the full name and the colour scale; drawn into the WebGL view, so recordings have it
const FONT = "https://cdn.jsdelivr.net/npm/three@0.169.0/examples/fonts/helvetiker_bold.typeface.json";
let font = null;
const TITLE = { scene: new THREE.Scene(), cam: new THREE.PerspectiveCamera(30, 1.6, 0.1, 50), g: null, mesh: null, plate: null, t: 0, cache: {} };
{
  const k = new THREE.DirectionalLight(0xffffff, 3.2); k.position.set(-3, 4, 6); TITLE.scene.add(k, new THREE.AmbientLight(0xbfd8e6, 1.1));
  const m = new THREE.DirectionalLight(0x7fc4ff, 1.6); m.position.set(5, -1, 2); TITLE.scene.add(m);
  TITLE.cam.position.set(0, 0, 9);
}
async function loadTitle() {
  if (!font) try { font = await new FontLoader().loadAsync(FONT); } catch (e) { console.warn("title font: " + e); }  // without it: the flat name only
}
function titleOf(g) {
  const key = g + AN.xc; if (TITLE.cache[key]) return TITLE.cache[key];
  const q = GASES[g], grp = new THREE.Group(), [, main, sub] = q.name.match(/^([A-Z][A-Zh]*|NO)(.*)$/);
  if (font) {
    const mat = [new THREE.MeshStandardMaterial({ color: 0xfff3dc, metalness: 0.15, roughness: 0.35 }), new THREE.MeshStandardMaterial({ color: 0xf0a52c, metalness: 0.3, roughness: 0.45 })];
    const word = (t, size, x, y) => {
      const geo = new TextGeometry(t, { font, size, depth: 0.42 * size ** 0.5, curveSegments: 10, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.03, bevelSegments: 3 });
      geo.computeBoundingBox(); const m = new THREE.Mesh(geo, mat); m.position.set(x, y, 0); grp.add(m); return x + geo.boundingBox.max.x;
    };
    const w = word(main, 1.35, 0, 0), end = sub ? word(sub, 0.75, w + 0.08, -0.3) : w;
    for (const m of grp.children) { m.position.x -= end / 2; m.position.z -= 0.2; }
    grp.userData.w = end;
  }
  // name and colour scale on a flat plate
  const cv = document.createElement("canvas"); cv.width = 1024; cv.height = 320; const c = cv.getContext("2d");
  c.shadowColor = "#04101a"; c.shadowBlur = 14; c.textAlign = "center"; c.fillStyle = "#fff";
  const name = q.long ? q.long.split(",")[0] : "carbon dioxide";
  if (font) { c.font = "600 78px system-ui,sans-serif"; c.fillText(name[0].toUpperCase() + name.slice(1), 512, 84); }
  else { c.font = "700 96px system-ui,sans-serif"; c.fillText(q.name, 512, 90); }
  const gr = c.createLinearGradient(152, 0, 872, 0); RDBU.forEach((v, i) => gr.addColorStop(i / 4, `rgb(${v.map((a) => Math.round(255 * a)).join(",")})`));
  c.fillStyle = gr; c.fillRect(152, 116, 720, 38);
  c.fillStyle = "#e7f3f6"; c.font = "600 58px system-ui,sans-serif";
  c.fillText(`−${AN.xc}`, 152, 216); c.fillText("0", 512, 216); c.fillText(`+${AN.xc}`, 872, 216);
  c.font = "500 54px system-ui,sans-serif"; c.fillText(`${q.unit} · column, against the mean`, 512, 290);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 2), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  return TITLE.cache[key] = { grp, plate };
}
function setTitle(g) {
  if (TITLE.mesh) TITLE.scene.remove(TITLE.mesh, TITLE.plate);
  TITLE.g = g; TITLE.t = 0; TITLE.mesh = TITLE.plate = null;
  if (!g) { for (const k in TITLE.cache) { const o = TITLE.cache[k]; o.plate.geometry.dispose(); o.plate.material.map.dispose(); o.plate.material.dispose(); for (const m of o.grp.children) { m.geometry.dispose(); m.material.forEach((x) => x.dispose()); } } TITLE.cache = {}; return; }
  const o = titleOf(g); TITLE.mesh = o.grp; TITLE.plate = o.plate; TITLE.scene.add(o.grp, o.plate);
  o.grp.position.y = 0.75; o.plate.position.y = -1.05;
}
function drawTitle(dt) {
  if (!TITLE.g) return;
  TITLE.t += dt;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches, a = Math.min(1, TITLE.t / 0.9), e = 1 - (1 - a) ** 3;
  TITLE.mesh.rotation.set(-0.12, still ? -0.35 : -0.35 * Math.cos(TITLE.t * 0.9) - (1 - e) * 2.6, 0);  // turns in, then swings gently
  TITLE.mesh.scale.setScalar(still ? 1 : 0.3 + 0.7 * e); TITLE.plate.material.opacity = FLY ? FLY.fade : 1;
  const slim = innerWidth < 761, w = slim ? Math.min(260, innerWidth * 0.58) : 340, h = w / 1.6, x = slim ? 4 : 10, y = innerHeight - h - (slim ? 72 : 10);  // slim screens: below the time
  renderer.setViewport(x, y, w, h); renderer.setScissor(x, y, w, h); renderer.setScissorTest(true);
  renderer.autoClear = false; renderer.clearDepth(); renderer.render(TITLE.scene, TITLE.cam); renderer.autoClear = true;
  renderer.setScissorTest(false); renderer.setViewport(0, 0, innerWidth, innerHeight);
}
async function tourAll(dur) {
  if (orbit) { orbit.on = false; orbit.pending = false; orbit = null; $("orbitBox").hidden = true; }
  const all = M.terrain.regions[0].id;
  if (REG.id !== all) { $("view").value = all; await loadRegion(all); return; }
  const { tgt, dir, dist } = regionView();
  fly = { t: 0, dur: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0.01 : dur > 0 ? dur : 6, p0: camera.position.clone(), q0: controls.target.clone(), q1: tgt, p1: tgt.clone().add(dir.multiplyScalar(dist)), zoom: true };
}
function stopOrbit() { if (orbit) { orbit.on = false; orbit.pending = false; $("orbStop").textContent = "Resume orbit"; } }
function portraitView() {  // the whole region, north up, centred between the top bar and the time bar -> {tgt, dir, dist}; null on a landscape screen
  if (camera.aspect >= 0.9) return null;
  const bare = document.body.classList.contains("bare"), tb = $("time").getBoundingClientRect(), k = $("clock").getBoundingClientRect();
  const top = bare ? (FLY ? 215 : 60) : Math.max($("intro").getBoundingClientRect().bottom + 60, k.bottom), bot = tb.height && !bare ? tb.top : innerHeight - 70;
  const W = 2 * 1.04, H = 2 * Math.max(0.3, (bot - top) / innerHeight) * 0.95, cy = 1 - (top + bot) / innerHeight;  // in screen units, -1 to 1; the empty border may pass the sides a little
  const dir = new THREE.Vector3(0, 0.78, 0.62).normalize(), t = Math.tan(camera.fov / 2 * Math.PI / 180), cam = camera.clone(), p = new THREE.Vector3();
  const xs = [xOfI(REG.i0), xOfI(REG.i1)], zs = [zOfJ(REG.j0), zOfJ(REG.j1)], tgt = new THREE.Vector3((xs[0] + xs[1]) / 2, 0, (zs[0] + zs[1]) / 2);
  let dist = Math.max(regW(), regH());
  for (let n = 0; n < 40; n++) {  // perspective: approach the distance and the centre step by step
    cam.position.copy(tgt).addScaledVector(dir, dist); cam.lookAt(tgt); cam.updateMatrixWorld();
    let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
    for (const x of xs) for (const z of zs) { p.set(x, 0, z).project(cam); x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    tgt.x += (x0 + x1) / 2 * dist * t * camera.aspect; tgt.z += 0.7 * (cy - (y0 + y1) / 2) * dist * t / dir.y;
    dist *= Math.max((x1 - x0) / W, (y1 - y0) / H) ** 0.7;
  }
  return { tgt, dir, dist };
}
function regionView() {
  let tgt = new THREE.Vector3(xOfI((REG.i0 + REG.i1) / 2), 0, zOfJ((REG.j0 + REG.j1) / 2));
  const size = Math.max(regW() / Math.max(camera.aspect, 0.6), regH());
  let dir = new THREE.Vector3(0, 0.78, 0.62).normalize(), dist = size * 1.05;
  controls.maxDistance = size * 3;
  const pv = portraitView(); if (pv) ({ tgt, dir, dist } = pv);
  return { tgt, dir, dist };
}
let homeView = false;  // the camera is where resetView put it: placed again when the screen changes (a phone's browser bars come and go)
controls.addEventListener("start", () => { homeView = false; });
function resetView(instant) {
  const { tgt, dir, dist } = regionView();
  if (instant) { controls.target.copy(tgt); camera.position.copy(tgt.clone().add(dir.multiplyScalar(dist))); controls.update(); }
  else flyTo(tgt, dist, dir);
  homeView = true;
}
async function loadRegion(id, instant) {
  const reg = M.terrain.regions.find((r) => r.id === id);
  status("Loading terrain…");
  try {
    let t = terrCache.get(id);
    if (!t) {
      const im = await loadPixels(`${DATA}terrain_${id}.png`);
      if (im.w !== reg.nx || im.h !== reg.ny) throw Error("terrain size mismatch");
      const h = new Float32Array(im.w * im.h), l = new Float32Array(im.w * im.h);
      for (let k = 0; k < h.length; k++) { h[k] = im.rgba[4 * k] * 256 + im.rgba[4 * k + 1] - M.terrain.offset; l[k] = im.rgba[4 * k + 2] > 127 ? 1 : 0; }
      t = { h, l };
      terrCache.set(id, t);
    }
    REG = reg; terrainH = t.h; landT = t.l;
    makeTerrain();
    respawnAll();
    for (const L of labelEls) L.y = NaN;
    resetView(instant);
    status("");
  } catch (e) { status("Could not load the terrain: " + e.message); }
}

// ---------- place labels and search ----------
let labelEls = [];
function makeLabels() {
  const box = $("labs");
  labelEls = TOWNS.filter((t) => M.labels.includes(t[0])).map((t) => {
    const el = document.createElement("div");
    el.className = "lab";
    el.textContent = t[0];
    box.append(el);
    const [x, z] = sceneOf(t[1], t[2]);
    return { el, x, z, y: NaN };
  });
}

// ---------- town labels behind the terrain ----------
// A label (an HTML overlay, outside the depth test) is hidden when the displayed terrain rises above the straight line
// from the camera to its anchor: the line is sampled every half lattice step (heights from terrainAt, the mesh's own
// triangles) until it climbs above the highest terrain. Checked every 100 ms; labels fade in and out (CSS, 180 ms).
let topH = 0, topOf = null, occClock = 0;
function occluded(x, y, z, e, step) {
  if (topOf !== terrainH) { topOf = terrainH; topH = 0; for (const v of terrainH) if (v > topH) topH = v; }
  const c = camera.position, dx = c.x - x, dy = c.y - y, dz = c.z - z, top = topH / 1000 * e, tol = 0.05;
  if (y > top) return false;
  const n = Math.min(6000, Math.ceil(Math.hypot(dx, dz) / step));
  for (let s = 1; s < n; s++) {
    const t = s / n, yy = y + dy * t;
    if (yy > top) return false;
    const h = terrainAt(x + dx * t, z + dz * t);
    if (h / 1000 * e > yy + tol) return true;
  }
  return false;
}
const tmp = new THREE.Vector3();
function updateLabels(now) {
  const on = $("labels").checked, dist = camera.position.distanceTo(controls.target), e = exag();
  const check = now - occClock > 100, step = 0.5 * Math.min((REG.i1 - REG.i0) * G.kx / (REG.nx - 1), (REG.j1 - REG.j0) * G.kz / (REG.ny - 1));
  if (check) occClock = now;
  for (const L of labelEls) {
    const y = terrainAt(L.x, L.z);
    if (!on || !Number.isFinite(y)) { L.el.style.display = "none"; continue; }
    const ya = y / 1000 * e + 0.3;
    tmp.set(L.x, ya, L.z).project(camera);
    const vis = tmp.z < 1 && Math.abs(tmp.x) < 1.05 && Math.abs(tmp.y) < 1.05;
    L.el.style.display = vis ? "block" : "none";
    if (!vis) continue;
    if (check) L.occ = occluded(L.x, ya, L.z, e, step);
    L.el.style.left = ((tmp.x + 1) / 2 * innerWidth) + "px"; L.el.style.top = ((1 - tmp.y) / 2 * innerHeight) + "px";
    L.sx = (tmp.x + 1) / 2 * innerWidth; L.sy = (1 - tmp.y) / 2 * innerHeight;
    L.el.style.opacity = L.occ || L.dc ? 0 : dist > 1.4 * regSize() ? 0.75 : 1;
  }
  if (check) {  // declutter: a label that overlaps one placed before it (higher in the town list) is hidden
    const put = [];  // the panels, the map time and the badge count as taken
    for (const s of ["#clock", "#intro", "#time", "#ftb", "#ctrl", ".site-brand"]) {
      const e = document.querySelector(s); if (!e || e.hidden) continue;
      const r = e.getBoundingClientRect(); if (r.width && getComputedStyle(e).display !== "none") put.push([r.left, r.top, r.right, r.bottom]);
    }
    for (const L of labelEls) {
      L.dc = false;
      if (L.el.style.display === "none" || L.occ) continue;
      if (!L.w) { L.w = L.el.offsetWidth; L.h = L.el.offsetHeight; }
      const b = [L.sx - L.w / 2 - 3, L.sy - 1.4 * L.h - 2, L.sx + L.w / 2 + 3, L.sy + 4];
      if (put.some((p) => b[0] < p[2] && b[2] > p[0] && b[1] < p[3] && b[3] > p[1])) L.dc = true; else put.push(b);
    }
  }
}
function searchPlaces() {
  const q = C.searchKey($("q").value.trim()), box = $("matches");
  box.replaceChildren();
  if (q.length < 2) return;
  for (const t of TOWNS.filter((t) => C.searchKey(t[0]).includes(q)).slice(0, 8)) {
    const b = document.createElement("button");
    b.textContent = t[0];
    b.onclick = () => {
      box.replaceChildren(); $("q").value = t[0];
      const [x, z] = sceneOf(t[1], t[2]);
      if (!cellAt(x, z)) { status(t[0] + " is outside the model domain"); setTimeout(() => status(""), 2500); return; }
      if (!Number.isFinite(terrainAt(x, z))) { status(t[0] + " is outside this view: choose another region"); setTimeout(() => status(""), 3000); return; }
      select(x, z);
      startOrbit(x, z, t[0]);
    };
    box.append(b);
  }
}

// ---------- compass: screen direction of true north at the view centre ----------
function updateCompass() {
  let al = 0;
  if (G.type !== "ll") { const [, lon] = latlonOf(controls.target.x, controls.target.z); al = GR.north(lon); }
  const d = new THREE.Vector3(50 * Math.sin(al), 0, -50 * Math.cos(al));
  const a = controls.target.clone().project(camera), b = controls.target.clone().add(d).project(camera);
  const ang = Math.atan2((b.x - a.x) * innerWidth, (b.y - a.y) * innerHeight);
  $("needle").style.transform = `rotate(${ang}rad)`;
}

// ---------- hide controls, now, share ----------
function nowHour() {
  if (!run || model.kind === "analysis") return null;
  const h = Math.round((Date.now() - run.t0 * 1000) / 3600000);
  return h >= 0 && h <= HMAX ? h : null;
}
function toast(t) { const e = $("toast"); e.textContent = t; e.style.display = "block"; clearTimeout(toast.k); toast.k = setTimeout(() => { e.style.display = "none"; }, 2500); }
function toggleBare(on) {
  const bare = document.body.classList.toggle("bare", on);
  requestAnimationFrame(placeClock);
  $("hide").textContent = bare ? "Show controls" : "Hide controls";
  $("fHide").textContent = bare ? "☰ Controls" : "✕ Hide";
  for (const L of labelEls) L.y = NaN;
}
const r1 = (v) => Math.round(v * 10) / 10;
function viewHash() {
  const q = new URLSearchParams();
  q.set("m", model.id); q.set("r", run.key); q.set("h", hour); q.set("v", REG.id);
  q.set("cam", [...camera.position.toArray(), ...controls.target.toArray()].map(r1).join(","));
  if (selected) q.set("p", `${selected.lat.toFixed(3)},${selected.lon.toFixed(3)}`);
  if (document.body.classList.contains("bare")) q.set("bare", 1);
  if (GAS !== "co2") q.set("gas", GAS);
  if (SAT) q.set("sat", $("satPass").value);
  if (OCO) q.set("oco", 1);
  q.set("lay", MODE); q.set("iso", $("iso").checked ? 1 : 0); q.set("cl", $("clouds").checked ? 1 : 0); q.set("dn", $("night").checked ? 1 : 0);
  return q.toString();
}
async function share() {
  const url = location.href.split("#")[0] + "#" + viewHash();
  history.replaceState(null, "", url);
  try { await navigator.clipboard.writeText(url); toast("Link to this view copied"); }
  catch (e) { toast("Link in the address bar: copy it from there"); }
}
async function applyHash() {
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.has("v") && M.terrain.regions.some((r) => r.id === q.get("v")) && q.get("v") !== REG.id) { $("view").value = q.get("v"); await loadRegion(q.get("v"), true); }
  const md = M.models.find((m) => m.id === q.get("m"));
  if (md) {
    $("model").value = md.id; $("model").onchange_fill();
    if (md.runs.some((r) => r.key === q.get("r"))) $("run").value = q.get("r");
    if (q.has("h")) hour = Number(q.get("h")) || 0;
    await selectRun();
  } else if (q.has("h")) setHour(Number(q.get("h")) || 0);
  const cam = (q.get("cam") || "").split(",").map(Number);
  if (cam.length === 6 && cam.every(Number.isFinite)) { camera.position.set(cam[0], cam[1], cam[2]); controls.target.set(cam[3], cam[4], cam[5]); controls.update(); homeView = false; }
  const pt = (q.get("p") || "").split(",").map(Number);
  if (pt.length === 2 && pt.every(Number.isFinite)) { const [x, z] = sceneOf(pt[0], pt[1]); select(x, z); }
  if (q.get("bare") === "1") toggleBare(true);
  if (q.has("lay")) setMode(Number(q.get("lay")) || 0);
  if (q.has("iso")) { $("iso").checked = q.get("iso") === "1"; applyIso(); }
  if (q.has("cl")) { $("clouds").checked = q.get("cl") === "1"; showHour(); }
  if (q.has("dn")) { $("night").checked = q.get("dn") === "1"; showHour(); }
  if (q.has("gas")) await setGas(q.get("gas"));
  if (q.has("sat")) { if ([...$("satPass").options].some((o) => o.value === q.get("sat"))) $("satPass").value = q.get("sat"); await satView(); }
  if (q.get("oco") === "1") await ocoView(cam.length === 6);
}

// ---------- timeline ----------
// ---------- the CO2M view: the column at the overpass, cloudy pixels masked; any change of time, run or layer leaves it ----------
// One pass: a strip SWATH km wide along the ground track. The orbit (inclination 98.2 deg, southbound at noon) crosses 37 N
// heading 13 deg west of south: 10 deg from the orbit plane, 3 more from the Earth's rotation. No real tracks exist before
// launch, so the strip is centred on a city.
const SWATH = 250, TRACK = 13, PASSES = { sf: [37.77, -122.42], la: [34.05, -118.25] };
const inSwath = (v, x, z) => Math.abs((x - v[0]) * v[2] + (z - v[1]) * v[3]) <= SWATH / 2;
function satPass() {
  if (!SAT) return;
  const p = PASSES[$("satPass").value], u = terrainMesh.material.uniforms;
  SAT.sw = null;
  if (p) {
    const [x, z] = sceneOf(...p), a = TRACK * Math.PI / 180, d = 0.5;  // a point up the track, d degrees north
    const [x2, z2] = sceneOf(p[0] + d, p[1] + d * Math.tan(a) / Math.cos(p[0] * Math.PI / 180)), L = Math.hypot(x2 - x, z2 - z);
    const v = [x, z, (z2 - z) / L, -(x2 - x) / L];  // a point on the track and the unit vector across it
    let n = 0, seen = 0;
    for (let c = 0; c < N; c++) if (!COVER || COVER[c]) { n++; if (SAT.m[c] <= SAT.cld * 255 && inSwath(v, xOfI(c % G.nx), zOfJ(Math.floor(c / G.nx)))) seen++; }
    SAT.sw = { v, seen: seen / n };
    u.uSw.value.set(...v);
  }
  u.uSwW.value = p ? SWATH / 2 : 0;
  $("satClear").textContent = SAT.sw ? `One ${SWATH} km pass measures ${Math.round(100 * SAT.sw.seen)} % of the domain (example track).` : `${Math.round(100 * SAT.clear)} % of the domain is cloud-free.`;
}
function satOff() {
  if (!SAT) return;
  SAT = null; terrainMesh.material.uniforms.uSat.value = 0; terrainMesh.material.uniforms.uSwW.value = 0; $("satPass").hidden = true;
  $("co2m").classList.remove("on"); $("legSat").hidden = true;
}
let satBusy = false;
async function satView() {
  if (SAT) { satOff(); showHour(); return; }
  if (satBusy || !run || !run.sat) return;
  satBusy = true;
  try {
    stopVideo();
    togglePlay(false);
    const rn = run, s = rn.sat;
    if (HMAX < s.h && RUNLOAD) { toast("Loading the forecast up to the overpass…"); while (run === rn && HMAX < s.h && R && (R.ready ?? R.nt) < R.nt) await sleep(0.2); }
    const im = await loadPixels(`${DATA}${model.id}/${rn.key}/sat.webp`);
    if (run !== rn || im.w * im.h !== N) return;
    const m = new Uint8Array(N);
    for (let c = 0; c < N; c++) wxData[4 * c + 2] = m[c] = im.rgba[4 * c];
    togglePlay(false); ocoOff(); if (GAS !== "co2") await setGas("co2"); setMode(1);
    SAT = { ...s, m };
    const u = terrainMesh.material.uniforms; u.uSat.value = 1; u.uSatC.value = s.cld;
    $("co2m").classList.add("on"); $("legSat").hidden = false;
    $("satPass").hidden = false; satPass();
    setHour(s.h);
  } catch (e) { toast("CO2M view: " + e.message); } finally { satBusy = false; }
}
// ---------- the OCO-2 view: a real pass, its good soundings averaged on PMAP's 3 km columns, as squares over PMAP's column CO2 ----------
// OCO-2 and PMAP differ by a nearly constant offset, and the city is far above the domain mean, so each is coloured by its difference
// from its own mean over the cells: the colours compare the pattern. The legend gives both means.
const OCOKM = 2.3;  // side of a square (the cells are 3 km apart: PMAP shows between them)
const RDBU = [[.02, .19, .38], [.26, .58, .76], [.97, .97, .97], [.84, .38, .30], [.40, .0, .12]];  // rampD of the shader
function rdbu(a) { const q = Math.max(-1, Math.min(1, a)) * 2 + 2, k = Math.min(3, Math.floor(q)); return RDBU[k].map((v, i) => v + (q - k) * (RDBU[k + 1][i] - v)); }
function ocoMesh() {  // the squares, laid on the terrain at its height scale (a dark one underneath makes the outline)
  if (!OCO) return;
  if (OCO.mesh) { scene.remove(OCO.mesh); OCO.mesh.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); }
  OCO.mesh = new THREE.Group();
  for (const [half, lift, order] of [[OCOKM / 2 + 0.16, 0.06, 5], [OCOKM / 2, 0.09, 6]]) {
    const pos = new Float32Array(OCO.pts.length * 12), idx = [];
    OCO.pts.forEach(([x, z], k) => {
      const y = Math.max(...[[0, 0], [-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => terrainAt(x + a * half, z + b * half) || 0)) / 1000 * exag() + lift;
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b], i) => pos.set([x + a * half, y, z + b * half], 12 * k + 3 * i));
      idx.push(4 * k, 4 * k + 2, 4 * k + 1, 4 * k, 4 * k + 3, 4 * k + 2);
    });
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(pos.length).fill(0.08), 3)); g.setIndex(idx);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, depthTest: false, transparent: true })); m.renderOrder = order; OCO.mesh.add(m);
  }
  scene.add(OCO.mesh); ocoColours();
}
function ocoColours() {
  if (!OCO || !OCO.mesh || !xcF) return;
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length, obs = mean(OCO.cells.map((c) => c[2]));
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);  // vertex colours are linear, the ramp is sRGB
  const col = OCO.mesh.children[1].geometry.attributes.color;
  OCO.cells.forEach((c, k) => { const v = rdbu((c[2] - obs) / AN.xc).map(lin); for (let i = 0; i < 4; i++) col.setXYZ(4 * k + i, ...v); });
  col.needsUpdate = true;
  $("ocoNote").textContent = `Colours: difference from the mean of the ${OCO.cells.length} measured cells (OCO-2 ${obs.toFixed(1)}, PMAP ${mean(OCO.pts.map(([, , c]) => xcF[c])).toFixed(1)} ppmv).`;
}
function ocoInfo() {
  if (!OCO || !selected) return "";
  let b = null, d = 1.6;
  OCO.pts.forEach(([x, z], k) => { const e = Math.hypot(x - selected.x, z - selected.z); if (e < d) { d = e; b = k; } });
  return b === null ? "" : `OCO-2 measured <b>${OCO.cells[b][2].toFixed(2)} ppmv</b> here<br>`;
}
function ocoOff() {
  if (!OCO) return;
  if (OCO.mesh) { scene.remove(OCO.mesh); OCO.mesh.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); }); }
  OCO = null; $("oco2").classList.remove("on"); $("legOco").hidden = true;
}
let ocoBusy = false;
async function ocoView(keepCam) {
  if (OCO) { ocoOff(); showHour(); return; }
  if (ocoBusy || !run || !run.oco) return;
  ocoBusy = true;
  try {
    stopVideo();
    togglePlay(false);
    const rn = run, o = rn.oco;
    if (HMAX < o.h && RUNLOAD) { toast("Loading the forecast up to the satellite pass…"); while (run === rn && HMAX < o.h && R && (R.ready ?? R.nt) < R.nt) await sleep(0.2); }
    if (run !== rn) return;
    togglePlay(false); satOff(); if (GAS !== "co2") await setGas("co2"); setMode(1); setHour(o.h);
    if (orbit && (orbit.on || orbit.pending)) stopOrbit();
    const pts = o.cells.map(([lat, lon]) => { const [x, z] = sceneOf(lat, lon), c = cellAt(x, z); return [x, z, c[0] * G.nx + c[1]]; });
    OCO = { ...o, pts }; $("oco2").classList.add("on"); $("legOco").hidden = false;
    ocoMesh(); showHour();
    if (keepCam !== true) { const x = pts.reduce((a, q) => a + q[0], 0) / pts.length, z = pts.reduce((a, q) => a + q[1], 0) / pts.length; flyTo(new THREE.Vector3(x, terrainAt(x, z) / 1000 * exag(), z), 75, new THREE.Vector3(0, 0.88, 0.48).normalize(), 2); }
  } catch (e) { ocoOff(); toast("OCO-2 view: " + e.message); } finally { ocoBusy = false; }
}
function setHour(h) { if (OCO && Math.abs(h - OCO.h) > 1e-3) ocoOff(); if (SAT && Math.abs(h - SAT.h) > 1e-3) satOff(); hour = Math.max(0, Math.min(HMAX, h)); if (rec && rec.loop && h > HMAX) { stopRec(); togglePlay(false); } showHour(); }
function togglePlay(on) {
  playing = on ?? !playing;
  for (const id of ["play", "fPlay"]) { $(id).textContent = playing ? "❚❚" + (id === "play" ? " Pause" : "") : "▶" + (id === "play" ? " Play" : ""); $(id).classList.toggle("on", playing); }
  clearInterval(playTimer);  // continuous: frame() moves the time on (PLAY model hours per second at 1x)
}

// ---------- recording and snapshots: the 3D view with the place names, the time and the credit ----------
// The WebGL canvas is copied each frame (right after it is drawn) onto a 2D canvas that adds the HTML overlays,
// which is recorded with MediaRecorder (MP4 where the browser supports it, otherwise WebM) and saved as a file.
let rec = null, snapWanted = false;
const recCv = document.createElement("canvas"), recCx = recCv.getContext("2d");
function recMime() {
  if (!window.MediaRecorder) return "";
  for (const m of ["video/mp4;codecs=avc1", "video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"]) if (MediaRecorder.isTypeSupported(m)) return m;
  return "";
}
function stamp() { const d = new Date(run.t0 * 1000 + hour * 3600000); return d.toISOString().slice(0, 13).replace(/[-T]/g, "") + "UTC"; }
function saveBlob(blob, name) {
  const a = document.createElement("a"), u = URL.createObjectURL(blob);
  a.href = u; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
}
function composeFrame() {
  const src = renderer.domElement, W = src.width, H = src.height, pr = W / innerWidth;
  if (recCv.width !== W || recCv.height !== H) { recCv.width = W; recCv.height = H; }
  const g = recCx;
  g.drawImage(src, 0, 0);
  g.textAlign = "center"; g.textBaseline = "alphabetic"; g.font = `${Math.round(11 * pr)}px system-ui,sans-serif`;
  for (const L of labelEls) {
    if (L.el.style.display === "none" || Number(L.el.style.opacity) === 0) continue;
    const x = parseFloat(L.el.style.left) * pr, y = parseFloat(L.el.style.top) * pr;
    g.fillStyle = "#fff"; g.beginPath(); g.arc(x, y, 2 * pr, 0, 6.283); g.fill();
    g.shadowColor = "#000"; g.shadowBlur = 4 * pr; g.fillText(L.el.textContent, x, y - 6 * pr); g.shadowBlur = 0;
  }
  // time at the top right (as the page label), model line at the bottom left, credit at the bottom right
  const t = run.t0 * 1000 + hour * 3600000, c = clockParts(t), u = pr, pad = 16 * u;
  g.shadowColor = "#07131f"; g.shadowBlur = 10 * u; g.fillStyle = "#e7f3f6"; g.textAlign = "right";
  g.font = `bold ${Math.round(32 * u)}px ui-monospace,Menlo,Consolas,monospace`; g.fillText(c.main, W - pad, pad + 27 * u);
  const tw = g.measureText(c.main).width;
  g.fillStyle = "#cfdee4"; g.font = `bold ${Math.round(19 * u)}px ui-monospace,Menlo,Consolas,monospace`; g.fillText(c.date, W - pad - tw - 10 * u, pad + 27 * u);
  g.fillStyle = "#a5c3d1"; g.font = `600 ${Math.round(15 * u)}px system-ui,sans-serif`; g.fillText(`${c.zone} · ${leadText(hour + (run.off || 0))}`, W - pad, pad + 48 * u);
  g.shadowBlur = 0;
  const grad = g.createLinearGradient(0, H - 60 * u, 0, H); grad.addColorStop(0, "rgba(3,15,25,0)"); grad.addColorStop(1, "rgba(3,15,25,.8)");
  g.fillStyle = grad; g.fillRect(0, H - 60 * u, W, 60 * u);
  // model line and credit share the bottom line when they fit (desktop); on a narrow (phone) frame the credit goes
  // above and the model line wraps at word boundaries
  g.font = `${Math.round(12 * u)}px system-ui,sans-serif`;
  const left = model.kind === "analysis" ? model.name : `${model.name}, start ${FMTUTC(startMs())}`;
  const right = `${M.title} · PMAP + IFS physics · ECMWF`, room = W - 2 * pad, lh = 16 * u;
  const wrap = txt => {
    const out = []; let cur = "";
    for (const w of txt.split(" ")) { const t2 = cur ? cur + " " + w : w; if (cur && g.measureText(t2).width > room) { out.push(cur); cur = w; } else cur = t2; }
    return cur ? [...out, cur] : out;
  };
  const one = g.measureText(left).width + g.measureText(right).width + 24 * u <= room;
  const lines = one ? [left] : wrap(left), nl = lines.length + (one ? 0 : 1);
  if (nl > 2) { const gh = (nl + 2) * lh, gr = g.createLinearGradient(0, H - gh, 0, H); gr.addColorStop(0, "rgba(3,15,25,0)"); gr.addColorStop(1, "rgba(3,15,25,.8)"); g.fillStyle = gr; g.fillRect(0, H - gh, W, gh); }
  g.textAlign = "left"; g.fillStyle = "#c9d6de";
  lines.forEach((l, i) => g.fillText(l, pad, H - pad - (lines.length - 1 - i) * lh));
  g.textAlign = "right"; g.fillStyle = "#ffffffb0";
  g.fillText(right, W - pad, one ? H - pad : H - pad - lines.length * lh);
}
function recButtons() {
  const on = !!rec, s = on ? Math.floor((performance.now() - rec.t0) / 1000) : 0, txt = on ? `■ Stop ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "● Record";
  for (const id of ["rec", "fRec"]) { $(id).textContent = id === "fRec" && !on ? "●" : txt; $(id).classList.toggle("on", on); }
}
function startRec(video) {
  const mime = recMime();
  if (!mime || !recCv.captureStream) { toast("This browser cannot record video: use Snapshot instead"); return; }
  composeFrame();
  const stream = recCv.captureStream(30), chunks = [];
  const mr = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: Number($("recQ").value) });
  mr.ondataavailable = (ev) => { if (ev.data.size) chunks.push(ev.data); };
  mr.onstop = () => { saveBlob(new Blob(chunks, { type: mime.split(";")[0] }), `${M.title.replace(/\W+/g, "-")}-${stamp()}.${mime.includes("mp4") ? "mp4" : "webm"}`); toast("Video saved to your downloads"); };
  rec = { mr, t0: performance.now(), video: video === true, loop: video !== true && $("recMode").value === "loop", lastH: hour };
  if (rec.loop) { setHour(0); togglePlay(true); }
  mr.start(1000);
  recButtons();
}
function stopRec() { if (!rec) return; rec.mr.stop(); if (rec.loop) togglePlay(false); rec = null; recButtons(); }
function recFrame() {
  if (snapWanted) { snapWanted = false; composeFrame(); recCv.toBlob((b) => b && saveBlob(b, `${M.title.replace(/\W+/g, "-")}-${stamp()}.png`), "image/png"); }
  if (!rec) return;
  composeFrame();
  if (rec.loop && hour < rec.lastH) { stopRec(); return; } // the forecast wrapped round: one loop recorded
  if (rec.loop && hour >= HMAX) { stopRec(); togglePlay(false); return; }
  rec.lastH = hour;
  if ((performance.now() - rec.t0) % 1000 < 40) recButtons();
}

// ---------- start ----------
const PLAY = 0.5;  // model hours per second at 1x: 24 h in 48 s, one model minute per frame of a 30 frames/s video
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (fly) {
    fly.t = Math.min(1, fly.t + dt / (fly.dur || 1.1));
    const e = fly.t < 0.5 ? 2 * fly.t * fly.t : 1 - (-2 * fly.t + 2) ** 2 / 2;
    if (fly.zoom) flyZoom(fly, e);
    else { camera.position.lerpVectors(fly.p0, fly.p1, e); controls.target.lerpVectors(fly.q0, fly.q1, e); }
    if (fly.t >= 1) { fly = null; if (orbit && orbit.pending) { orbit.pending = false; orbit.on = true; } }
  }
  if (orbit && orbit.on && !fly) stepOrbit(dt);
  if (playing && R) { const h = hour + dt * (FLY ? FLY.rate : PLAY * Number($("speed").value)); setHour(h > HMAX ? (FLY ? HMAX : rec && rec.loop ? HMAX + 1e-3 : 0) : h); }
  controls.update();
  const dist = camera.position.distanceTo(controls.target);
  if (REG) { // keep the camera above the ground (high terrain exaggeration, close-up tiles)
    const g = terrainAt(camera.position.x, camera.position.z), gy = g / 1000 * exag() + Math.max(0.03, dist * 0.02);
    if (g === g && camera.position.y < gy) camera.position.y = gy;
  }
  // fewer samples and a coarser cloud target while the camera or the timeline moves; refine once it settles
  const mv = !!(fly || (orbit && orbit.on) || playing || dragging || now - lastMove < 250) ? 1 : 0;
  if (mv !== moving) { moving = mv; resizeCloudRT(); }
  if (cloudMesh && TIERS[QUAL]) { const u = cloudMesh.material.uniforms; u.uNear.value = Math.max(4, 0.35 * dist); u.uSteps.value = moving ? TIERS[QUAL].move : TIERS[QUAL].steps; }
  camera.near = Math.max(0.2, dist / 2000); camera.far = dist * 20 + 2000; camera.updateProjectionMatrix();
  if (marker) { marker.scale.setScalar(camera.position.distanceTo(marker.position) * 0.018); marker.userData.ring.scale.setScalar(1 + 0.3 * Math.abs(Math.sin(now / 500))); }
  if (terrainMesh) {  // haze: clear around the view, thicker towards the horizon; the sky behind takes the haze colour
    const u = terrainMesh.material.uniforms, d = u.uDayLight.value;
    u.uCam.value.copy(camera.position); u.uTime.value = now / 1000;
    u.uFogD.value.set(dist * 1.2 + 2, dist * 9 + 60);
    u.uFogC.value.setRGB(0.07 + 0.53 * d, 0.10 + 0.58 * d, 0.13 + 0.62 * d);
    if (scene.fog) { scene.fog.color.copy(u.uFogC.value); scene.fog.near = u.uFogD.value.x; scene.fog.far = u.uFogD.value.y * 1.6; }
    if (sky) { sky.position.copy(camera.position); sky.material.uniforms.uHaze.value.copy(u.uFogC.value); sky.material.uniforms.uDay.value = d; }
  }
  if (REG) { updateDem(now); updateCoast(now); updateOrtho(now); updateBld(now); updateLandmarks(); stepRibbons(dt); stepDrops(dt); updateLabels(performance.now()); updateCompass(); }
  if (FLY && terrainMesh) terrainMesh.material.uniforms.uOpac.value = OPAC[1] * FLY.fade;
  renderer.render(scene, camera);
  if (cloudMesh && cloudMesh.visible) {
    updateTerrainShadow();
    renderer.setRenderTarget(cloudRT);
    renderer.setClearColor(0x000000, 0); renderer.clear();
    renderer.render(cloudScene, camera);
    renderer.setRenderTarget(null);
    renderer.autoClear = false; renderer.render(cloudQuad, camera); renderer.autoClear = true;
  }
  drawTitle(dt);
  recFrame();
  trackPerf(dt);
  if (now - perf.n > 500) { perf.n = now; showPerf(); }
  requestAnimationFrame(frame);
}

function onResize() {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  resizeCloudRT();
  if (ribbons) ribbons.material.uniforms.uRes.value.set(innerWidth, innerHeight);
  if (homeView && REG && camera.aspect < 0.9 && !fly && !orbit) resetView(true);
}
addEventListener("resize", onResize);
addEventListener("orientationchange", () => setTimeout(onResize, 250)); // iOS reports the new size a little later
addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" && e.target.type !== "range") return;
  if (e.target.tagName === "SELECT") return;
  if (e.key === " ") { e.preventDefault(); togglePlay(); }
  if (e.key === "h" || e.key === "H") toggleBare();
  if (e.key === "," || e.key === "[") setHour(hour - 1);
  if (e.key === "." || e.key === "]") setHour(hour + 1);
});

// ---------- landscape colour mode and isobars ----------
const MODES = ["CO2 near surface", "Column CO2", "Wind speed", "Terrain"];
function setMode(m) {
  if (m !== 1 && (SAT || OCO)) { satOff(); ocoOff(); showHour(); }
  MODE = m;
  const u = terrainMesh.material.uniforms;
  u.uMode.value = m;
  for (const b of $("modes").children) b.classList.toggle("on", Number(b.dataset.m) === m);
  $("opacRow").hidden = !(m in OPAC);
  if (m in OPAC) { $("opac").value = OPAC[m]; u.uOpac.value = OPAC[m]; $("opacV").textContent = Math.round(OPAC[m] * 100) + " %"; }
  $("legCo2").hidden = m !== 0; $("legXc").hidden = m !== 1; $("legWind").hidden = m !== 2;
}
function applyIso() {
  const u = terrainMesh.material.uniforms;
  u.uIso.value = $("iso").checked && has("ms") ? 1 : 0;
  u.uIsoStep.value = Number($("isoStep").value);
}
function topDown() {
  const d = camera.position.distanceTo(controls.target);
  flyTo(controls.target.clone(), d, new THREE.Vector3(0, 1, 0.001));
}

function legend() {
  const D = "linear-gradient(90deg,rgb(5,48,97),rgb(66,148,194) 25%,rgb(247,247,247) 50%,rgb(214,97,77) 75%,rgb(103,0,31))";
  $("barCo2").style.background = $("barXc").style.background = D;
  const lab = ["<20", "20–40", "40–60", "60–90", "90+"];
  const lgrad = (stops) => `linear-gradient(90deg,${stops.map((s, k) => `rgb(${s[1].map((c) => Math.round(c * 255)).join(",")}) ${((s[0] - stops[0][0]) / (stops[stops.length - 1][0] - stops[0][0]) * 100).toFixed(0)}%`).join(",")})`;
  $("barWind").style.background = lgrad(C.WSPD);
  $("bands").innerHTML = C.WIND_BANDS.map((b, k) => `<span style="background:${b[1]};height:${8 + 2 * b[2]}px;line-height:${8 + 2 * b[2]}px">${lab[k]}</span>`).join("");
}

async function main() {
  legend();
  try {
    [M, TOWNS] = await Promise.all([fetch(DATA + "meta.json", { cache: "no-cache" }).then((r) => r.json()), fetch(DATA + "towns.json").then((r) => r.json())]);
  } catch (e) { status("Could not load the data: " + e.message); return; }
  G = M.grid; GR = C.makeGrid(G); N = G.nx * G.ny; CX = (G.nx - 1) / 2; CZ = (G.ny - 1) / 2;
  for (const f in M.enc) DEC[f] = C.decoder(M.enc[f]);
  const tz = M.tz;
  FMT = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  HFMT = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" });
  DFMT = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" });
  ZFMT = new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "short" });
  CFMT = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  MFMT = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "short", day: "numeric", weekday: "short", hour: "numeric", hour12: true });
  const rs = M.rsub || 2;
  RW = Math.ceil(G.nx / rs); RH = Math.ceil(G.ny / rs);
  allF = new Set(M.models.flatMap((m) => m.fields));
  RLEV = [...allF].filter((f) => isRh(f) && f[0] === "r").map((f) => Number(f.slice(1))).sort((a, b) => b - a);
  if (!RLEV.length) { $("clouds").checked = false; $("cloudRow").hidden = true; }
  if (![...allF].includes("ms")) $("isoRow").hidden = true;
  $("isoStep").value = Math.max(G.nx * G.kx, G.ny * G.kz) > 2500 ? "4" : "2";
  makeWxTexture();
  if (M.cover) {
    const im = await loadPixels(DATA + "cover.png");
    COVER = new Uint8Array(N);
    for (let k = 0; k < N; k++) COVER[k] = im.rgba[4 * k] > 127 ? 1 : 0;
  }
  REG = M.terrain.regions[0]; // the trails are seeded over the first region before its terrain loads
  makeRibbons();
  makeDrops();
  makeClouds();
  makeLabels();
  for (const r of M.terrain.regions) $("view").append(new Option(r.name, r.id));
  await loadDemMeta();
  await loadCoastMeta();
  await loadOrthoMeta();
  await loadBldMeta();
  await loadLandmarks();
  await loadRegion("all", true);
  $("dem").onchange = () => { demKey = ""; demClock = 0; };
  if ($("lakes")) $("lakes").onchange = () => { coastKey = ""; coastClock = 0; };
  for (const m of M.models) $("model").append(new Option(m.name, m.id));
  const fillRuns = () => {
    const md = M.models.find((m) => m.id === $("model").value), cur = $("run").value || M.defaultRun;
    $("run").replaceChildren(...md.runs.map((r) => { const b = (r.t0 - 3600 * (r.off || 0)) * 1000; return new Option(md.kind === "analysis" ? r.label : FMTUTC(b) + " (" + DFMT.format(new Date(b)) + ")" + ((r.gases || []).length > 3 ? " · 4 gases" : (r.gases || []).length > 1 ? " · " + r.gases.map((g) => GASES[g].name).join(" + ") : ""), r.key); }));
    $("run").value = md.runs.some((r) => r.key === cur) ? cur : md.runs[0].key;
  };
  $("model").value = M.defaultModel || M.models[0].id;
  fillRuns();
  $("run").value = M.defaultRun || $("run").value;
  model = M.models.find((m) => m.id === $("model").value);
  run = model.runs.find((r) => r.key === $("run").value) || model.runs[0];
  hour = 0;
  $("model").onchange_fill = fillRuns;
  $("model").onchange = () => { fillRuns(); selectRun(); };
  $("now").onclick = () => { const h = nowHour(); if (h !== null) setHour(h); };
  $("hide").onclick = () => toggleBare();
  const sheet = (which) => {  // phone: About below the top bar, Settings above the time bar; one at a time
    const ab = which === "about" && !$("intro").classList.contains("open"), st = which === "set" && !document.body.classList.contains("sheet");
    $("intro").classList.toggle("open", ab); document.body.classList.toggle("sheet", st);
    $("aboutBtn").textContent = ab ? "Close" : "About"; $("setBtn").textContent = st ? "Close settings" : "Settings";
    $("aboutBtn").setAttribute("aria-expanded", ab); $("setBtn").setAttribute("aria-expanded", st);
    if (ab) $("intro").querySelector("details").open = true;
    placeClock();
  };
  $("aboutBtn").onclick = () => sheet("about");
  $("setBtn").onclick = () => sheet("set");
  $("cleanBtn").onclick = () => { sheet(""); toggleBare(true); };
  $("share").onclick = share;
  $("run").onchange = selectRun;
  $("hour").oninput = () => setHour(Number($("hour").value));
  $("prev").onclick = () => setHour(hour - 1);
  $("next").onclick = () => setHour(hour + 1);
  $("anCo2").onchange = () => { AN.co2 = RANGE[GAS][0] = Number($("anCo2").value); $("c2lo").textContent = "−" + AN.co2; $("c2hi").textContent = "+" + AN.co2; showHour(); };
  $("anXc").onchange = () => { AN.xc = RANGE[GAS][1] = Number($("anXc").value); $("xclo").textContent = "−" + AN.xc; $("xchi").textContent = "+" + AN.xc; showHour(); };
  $("peak").hidden = true;
  $("video").onclick = () => video(); $("vidSign").onclick = stopVideo;
  // any other control stops the video first (recording and hiding the panels do not)
  const other = (e) => { const b = e.target.closest("button,input,select"); if (FLY && b && !["video", "fHide", "hide", "rec", "fRec", "snap"].includes(b.id)) { stopVideo(); if (["play", "fPlay"].includes(b.id)) e.stopPropagation(); } };
  for (const id of ["time", "ftb", "ctrl"]) for (const ev of ["click", "input"]) $(id).addEventListener(ev, other, true);
  addEventListener("keydown", (e) => { if (FLY && ["Escape", " ", ",", ".", "[", "]"].includes(e.key)) { stopVideo(); if (e.key === " ") { e.preventDefault(); e.stopImmediatePropagation(); } } }, true);
  if ($("tourCity")) { if (!$("tourCity").onclick) $("tourCity").onclick = () => tourCity(); $("tourAll").onclick = () => tourAll(); }
  $("play").onclick = () => togglePlay();
  $("exag").oninput = setHeights;
  $("view").onchange = () => loadRegion($("view").value, false);
  $("reset").onclick = () => resetView(false);
  $("q").oninput = searchPlaces;
  $("modes").innerHTML = MODES.map((t, k) => `<button data-m="${k}">${t}</button>`).join("");
  for (const b of $("modes").children) b.onclick = () => setMode(Number(b.dataset.m));
  $("gases").innerHTML = Object.entries(GASES).map(([g, q]) => `<button data-g="${g}" style="flex:1 1 0;max-width:110px" title="${q.long || "carbon dioxide"}">${q.name}</button>`).join("");
  for (const b of $("gases").children) b.onclick = () => setGas(b.dataset.g);
  gasNow("co2");
  $("opac").oninput = () => { OPAC[MODE] = Number($("opac").value); setMode(MODE); };
  setMode(1);  // opens on the column CO2
  $("iso").onchange = applyIso; $("isoStep").onchange = applyIso;
  for (const id of ["clouds", "clev", "cthr", "cden", "cdet", "cself", "orig", "cdetOn", "tshadow", "cfine", "csee"]) $(id).oninput = () => updateClouds(hour);
  for (const id of ["clouds", "cself", "orig", "cdetOn", "tshadow", "clev"]) $(id).onchange = () => updateClouds(hour);
  $("quality").onchange = () => setQuality($("quality").value);
  $("night").onchange = () => { shadowKey = ""; showHour(); };
  $("csrc").onchange = () => { CSRC = $("csrc").value; dropVolumes(); updateClouds(hour); };
  if (RLEV.some((p) => [...allF].includes("w" + p))) $("csrcRow").hidden = false;
  if (RLEV.some((p) => [...allF].includes("c" + p))) { $("csrcRow").hidden = false; CSRC = "c"; $("csrc").value = "c"; }
  if ($("lsnow")) $("lsnow").onchange = () => showHour();
  if (!TIERS.low || PHONE) $("tshadow").checked = false;
  setQuality(QUAL === "off" ? "off" : "auto");
  if (new URLSearchParams(location.hash.slice(1)).get("perf") === "1" || /[?&]perf/.test(location.search)) $("perf").hidden = false;
  addEventListener("keydown", (e) => { if (e.key === "p" && e.target.tagName !== "INPUT") $("perf").hidden = !$("perf").hidden; });
  $("topdown").onclick = topDown;
  $("orbStop").onclick = () => { if (orbit && (orbit.on || orbit.pending)) stopOrbit(); else if (orbit) { orbit.on = true; $("orbStop").textContent = "Stop orbit"; } };
  controls.addEventListener("start", () => { stopVideo(); fly = null; if (orbit && (orbit.on || orbit.pending)) stopOrbit(); });
  $("speed").onchange = () => { $("fSpeed").value = $("speed").value; if (playing) togglePlay(true); };
  $("fSpeed").onchange = () => { $("speed").value = $("fSpeed").value; if (playing) togglePlay(true); };
  $("fPlay").onclick = () => togglePlay();
  $("fPrev").onclick = () => setHour(hour - 1);
  $("fNext").onclick = () => setHour(hour + 1);
  $("fNow").onclick = () => { const h = nowHour(); if (h !== null) setHour(h); };
  $("fHide").onclick = () => toggleBare();
  $("co2m").onclick = satView; $("oco2").onclick = () => ocoView();
  $("satPass").onchange = () => { satPass(); showHour(); };
  $("rec").onclick = $("fRec").onclick = () => (rec ? stopRec() : startRec());
  $("snap").onclick = () => { snapWanted = true; };
  if (!recMime()) $("recNote").textContent = "This browser cannot record video here; snapshots still work.";
  $("tf").onclick = () => { if ($("mgText").hidden) showTextForecast(); else $("mgText").hidden = true; };
  setTimeout(placeClock, 500);  // the brand badge arrives with a deferred script
  requestAnimationFrame(frame);
  await selectRun();
  await applyHash();
  // place the camera at once (no flight): dist km from (lat, lon), looking down at tilt degrees from the horizon
  const lookAt = (lat, lon, dist, tilt = 35, az = 200) => {
    const [fj, fi] = GR.index(lat, lon), x = xOfI(fi), z = zOfJ(fj), g = terrainAt(x, z), y = (Number.isFinite(g) ? Math.max(g, 0) : 0) / 1000 * exag();
    const r = Math.PI / 180, c = new THREE.Vector3(x, y, z);
    fly = null; if (orbit) { orbit.on = false; orbit.pending = false; }
    controls.target.copy(c);
    camera.position.copy(c).add(new THREE.Vector3(Math.sin(az * r) * Math.cos(tilt * r), Math.sin(tilt * r), Math.cos(az * r) * Math.cos(tilt * r)).multiplyScalar(dist));
    controls.update();
  };
  window.PMAP3D = { setHour, loadRegion, sceneOf, terrainAt, exag, camera, controls, lookAt, get hour() { return hour; }, get video() { return FLY && { ...FLY, gas: TITLE.g, orbit: orbit && orbit.name, flying: !!fly, playing }; }, get terrain() { return terrainMesh; } }; // for scripted views and tests
}
main();
