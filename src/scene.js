import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { seats, rows, state, PITCH, REC_PITCH, soldSeats, occupancy } from './data.js';

// 3D cinema hall: room, seats, lighting, post-processing and the camera.

const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias:true, powerPreference:'high-performance' });
const IS_PHONE = Math.min(screen.width, screen.height) <= 600;
renderer.setPixelRatio(Math.min(devicePixelRatio, IS_PHONE ? 1.5 : 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = false;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
RectAreaLightUniformsLib.init();

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x020203);
scene.fog = new THREE.FogExp2(0x050506, 0.018);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.03;

const camera = new THREE.PerspectiveCamera(52, innerWidth/innerHeight, 0.05, 80);

/* ---------- procedural textures ---------- */
function noiseCanvas(size, fn) {
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d'); const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const v = fn(x, y); const i = (y*size + x) * 4;
    img.data[i] = img.data[i+1] = img.data[i+2] = v; img.data[i+3] = 255;
  }
  g.putImageData(img, 0, 0); return c;
}
function tex(c, rx, ry, srgb=false) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx, ry);
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
// woven fabric
const fabricC = noiseCanvas(256, (x, y) => {
  const weave = ((x % 4 < 2) ^ (y % 4 < 2)) ? 30 : 0;
  return 120 + weave + (Math.random() * 60 - 30);
});
const fabricBump = tex(fabricC, 3, 3);
// carpet
const carpetC = noiseCanvas(512, (x, y) => 52 + Math.random()*16);
const carpetMap = tex(carpetC, 6, 6, true);
const carpetBump = tex(carpetC, 6, 6);
// acoustic wall felt
const feltC = noiseCanvas(256, () => 90 + Math.random()*40);
const feltBump = tex(feltC, 6, 6);

/* ---------- materials ---------- */
const M = {
  seat: new THREE.MeshStandardMaterial({ color:0xffffff, roughness:0.92, metalness:0, bumpMap:fabricBump, bumpScale:0.25 }),
  arm:  new THREE.MeshStandardMaterial({ color:0x121214, roughness:0.55, metalness:0.1 }),
  metal:new THREE.MeshStandardMaterial({ color:0x2a2a2e, roughness:0.35, metalness:0.9 }),
  carpet:new THREE.MeshStandardMaterial({ color:0x2a2a30, map:carpetMap, roughness:1 }),
  riser:new THREE.MeshStandardMaterial({ color:0x1b1b1f, map:carpetMap, roughness:1 }),
  wall: new THREE.MeshStandardMaterial({ color:0x15151a, roughness:0.95, bumpMap:feltBump, bumpScale:1.5 }),
  wallPanel: new THREE.MeshStandardMaterial({ color:0x1e1d22, roughness:0.9, bumpMap:feltBump, bumpScale:1.2 }),
  ceil: new THREE.MeshStandardMaterial({ color:0x0a0a0c, roughness:0.95 }),
  stage:new THREE.MeshStandardMaterial({ color:0x1a1a1d, roughness:0.38, metalness:0.2 }),
  mask: new THREE.MeshStandardMaterial({ color:0x020202, roughness:1 }),
  led:  new THREE.MeshStandardMaterial({ color:0x000000, emissive:0xffd9a8, emissiveIntensity:0.9 }),
  down: new THREE.MeshStandardMaterial({ color:0x000000, emissive:0xfff1dc, emissiveIntensity:1.2 }),
  step: new THREE.MeshStandardMaterial({ color:0x000000, emissive:0xffc27a, emissiveIntensity:0.8 }),
  exit: new THREE.MeshStandardMaterial({ color:0x000000, emissive:0x22ff88, emissiveIntensity:1.2 }),
};

/* ---------- room geometry ---------- */
const lastRow = rows[rows.length-1];
const ROOM = { w: 17, h: 8.6, back: lastRow.z + 2.6 };
const add = (geo, mat, x, y, z, opts={}) => {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z);
  if (opts.ry) m.rotation.y = opts.ry; if (opts.rx) m.rotation.x = opts.rx;
  m.receiveShadow = opts.recv !== false; m.castShadow = !!opts.cast;
  scene.add(m); return m;
};
// floor
add(new THREE.PlaneGeometry(ROOM.w, ROOM.back + 2), M.carpet, 0, 0, ROOM.back/2 - 1, { rx:-Math.PI/2 });
// ceiling
add(new THREE.PlaneGeometry(ROOM.w, ROOM.back + 2), M.ceil, 0, ROOM.h, ROOM.back/2 - 1, { rx:Math.PI/2 });
// front wall + back wall
add(new THREE.PlaneGeometry(ROOM.w, ROOM.h), M.mask, 0, ROOM.h/2, -0.6);
add(new THREE.PlaneGeometry(ROOM.w, ROOM.h), M.wall, 0, ROOM.h/2, ROOM.back, { ry:Math.PI });
// side walls with acoustic panels and LED strips
for (const side of [-1, 1]) {
  const x = side * ROOM.w/2;
  add(new THREE.PlaneGeometry(ROOM.back + 1, ROOM.h), M.wall, x, ROOM.h/2, ROOM.back/2 - 0.5, { ry: -side*Math.PI/2 });
  // panels
  const pg = new THREE.BoxGeometry(0.08, 1, 1);
  for (let z = 0.4; z < ROOM.back - 0.4; z += 1.25) {
    const p = add(pg, M.wallPanel, x - side*0.05, 0, z + 0.6);
    p.scale.set(1, ROOM.h - 1.2, 1.15); p.position.y = ROOM.h/2 + 0.2;
  }
  // vertical LED strips (front section, taper as in the reference)
  const sg = new THREE.BoxGeometry(0.035, 1, 0.035);
  for (let i = 0; i < 9; i++) {
    const z = 0.9 + i * 0.95;
    const top = ROOM.h - 0.5 - i * 0.28;
    const bottom = 0.15 + Math.max(0, i - 4) * 0.25;
    const s = add(sg, M.led, x - side*0.12, (top + bottom)/2, z, { recv:false });
    s.scale.y = top - bottom;
  }
  // warm wash from strips
  const wash = new THREE.RectAreaLight(0xffcf9a, 0.25, 8.6, ROOM.h - 1);
  wash.position.set(x - side*0.15, ROOM.h/2, 4.7);
  wash.lookAt(0, ROOM.h/2, 4.7);
  scene.add(wash);
  // exit sign near back
  add(new THREE.BoxGeometry(0.04, 0.18, 0.5), M.exit, x - side*0.1, 2.8, ROOM.back - 1.2, { recv:false });
}

// stage under screen
const STAGE_D = 2.6;
add(new THREE.BoxGeometry(ROOM.w - 0.4, 0.75, STAGE_D), M.stage, 0, 0.375, -0.6 + STAGE_D/2, { cast:false });
add(new THREE.BoxGeometry(ROOM.w - 0.4, 0.02, 0.02), M.step, 0, 0.74, -0.6 + STAGE_D, { recv:false });

// screen
const SCR = { w: 15.4, h: 6.5, y: 4.5, z: -0.45 }; // near wall-to-wall, IMAX-style
const screenCanvas = document.createElement('canvas');
screenCanvas.width = 1280; screenCanvas.height = 720;
const sctx = screenCanvas.getContext('2d');
sctx.fillStyle = '#050505'; sctx.fillRect(0,0,1280,720);
const screenTex = new THREE.CanvasTexture(screenCanvas);
screenTex.colorSpace = THREE.SRGBColorSpace;
screenTex.minFilter = THREE.LinearFilter;
// very slight curve for realism
const screenGeo = new THREE.PlaneGeometry(SCR.w, SCR.h, 48, 1);
{ const p = screenGeo.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i); p.setZ(i, (x*x) * 0.012); } p.needsUpdate = true; screenGeo.computeVertexNormals(); }
const screenMat = new THREE.MeshBasicMaterial({ map: screenTex, toneMapped:false, color: new THREE.Color(1.15,1.15,1.15) });
add(screenGeo, screenMat, 0, SCR.y, SCR.z, { recv:false });
// black masking frame
for (const [w,h,x,y] of [[SCR.w+1.2,0.35,0,SCR.y+SCR.h/2+0.17],[SCR.w+1.2,0.3,0,SCR.y-SCR.h/2-0.15],[0.4,SCR.h,SCR.w/2+0.38,SCR.y],[0.4,SCR.h,-SCR.w/2-0.38,SCR.y]])
  add(new THREE.BoxGeometry(w, h, 0.1), M.mask, x, y, SCR.z + 0.25);
// light cast by the screen (colour follows the film)
const screenLight = new THREE.RectAreaLight(0x9fdc9f, 5, SCR.w, SCR.h);
screenLight.position.set(0, SCR.y, SCR.z + 0.1);
screenLight.lookAt(0, SCR.y, 10);
scene.add(screenLight);

// ceiling downlights
const discG = new THREE.CylinderGeometry(0.07, 0.07, 0.02, 48);
const ringG = new THREE.TorusGeometry(0.1, 0.015, 12, 48);
const downs = [];
for (const z of [3.2, 7.5, 11.5, 15.5]) for (const x of [-4.8, -1.6, 1.6, 4.8]) {
  if (z === 3.2 && Math.abs(x) < 2) continue;
  add(discG, M.down, x, ROOM.h - 0.01, z, { recv:false });
  const r = add(ringG, M.metal, x, ROOM.h - 0.02, z, { rx:Math.PI/2, recv:false });
  downs.push([x, z]);
}
// a few real spotlights (dimmed, "show mode")
const spots = [];
[[-4.8,7.5],[4.8,7.5],[-1.6,11.5],[1.6,11.5],[-4.8,15.5],[4.8,15.5]].forEach(([x,z], i) => {
  const s = new THREE.SpotLight(0xffe6c4, 3, 0, 0.42, 0.9, 2);
  s.position.set(x, ROOM.h - 0.05, z);
  s.target.position.set(x, 0, z + 0.3);
  s.castShadow = false;
  s.shadow.mapSize.set(1024, 1024); s.shadow.bias = -0.0004; s.shadow.radius = 4;
  scene.add(s, s.target); spots.push(s);
});
scene.add(new THREE.HemisphereLight(0x1a1a24, 0x080806, 0.06));

/* ---------- risers & aisle lights ---------- */
rows.forEach((row, r) => {
  if (row.y > 0) {
    const g = new THREE.BoxGeometry(ROOM.w - 0.02, row.y, (r === rows.length-1 ? ROOM.back - row.z + row.depth/2 : row.depth) + 0.02);
    const zc = r === rows.length-1 ? (row.z - row.depth/2 + ROOM.back)/2 : row.z;
    const m = add(g, M.riser, 0, row.y/2, zc);
    // top carpet
    const top = add(new THREE.PlaneGeometry(ROOM.w - 0.02, g.parameters.depth), M.carpet, 0, row.y + 0.002, zc, { rx:-Math.PI/2 });
  }
  // step lights at each aisle on riser front edge
  const xs = [];
  for (let b = 0; b < row.blocks.length - 1; b++) {
    const a = row.blocks[b][row.blocks[b].length-1], c = row.blocks[b+1][0];
    xs.push((a.x + c.x)/2);
  }
  xs.forEach(x => {
    if (row.y > 0) add(new THREE.BoxGeometry(0.6, 0.02, 0.02), M.step, x, row.y - 0.05, row.z - row.depth/2 - 0.005, { recv:false });
  });
});

/* ---------- seats (instanced) ---------- */
const seatParts = {
  cushion: new RoundedBoxGeometry(0.54, 0.15, 0.52, 3, 0.06),
  back:    new RoundedBoxGeometry(0.56, 0.8, 0.15, 3, 0.07),
  head:    new RoundedBoxGeometry(0.46, 0.2, 0.11, 3, 0.05),
  arm:     new RoundedBoxGeometry(0.08, 0.08, 0.58, 2, 0.035),
  post:    new THREE.BoxGeometry(0.06, 0.55, 0.36),
  recCush: new RoundedBoxGeometry(0.66, 0.24, 0.62, 3, 0.09),
  recBack: new RoundedBoxGeometry(0.68, 0.9, 0.26, 3, 0.1),
  recFoot: new RoundedBoxGeometry(0.62, 0.36, 0.14, 3, 0.06),
  recArm:  new RoundedBoxGeometry(0.13, 0.42, 0.8, 3, 0.05),
};
const std = seats.filter(s => !s.rec), rec = seats.filter(s => s.rec);
function inst(geo, mat, n, cast=true) {
  const m = new THREE.InstancedMesh(geo, mat, n);
  m.castShadow = cast; m.receiveShadow = true; scene.add(m); return m;
}
const I = {
  cushion: inst(seatParts.cushion, M.seat, std.length),
  back:    inst(seatParts.back, M.seat, std.length),
  head:    inst(seatParts.head, M.seat, std.length),
  arm:     inst(seatParts.arm, M.arm, std.length + 6),
  post:    inst(seatParts.post, M.metal, std.length + 6),
  rCush:   inst(seatParts.recCush, M.seat, rec.length),
  rBack:   inst(seatParts.recBack, M.seat, rec.length),
  rFoot:   inst(seatParts.recFoot, M.seat, rec.length),
  rArm:    inst(seatParts.recArm, M.arm, rec.length + 6),
};
const tmp = new THREE.Object3D(), base = new THREE.Matrix4(), local = new THREE.Matrix4(), out = new THREE.Matrix4();
const q = new THREE.Quaternion(), eul = new THREE.Euler(), v3 = new THREE.Vector3(), one = new THREE.Vector3(1,1,1);
function put(mesh, i, s, lx, ly, lz, rx=0) {
  base.compose(v3.set(s.x, s.y, s.z), q.setFromEuler(eul.set(0, s.yaw, 0)), one);
  local.compose(v3.set(lx, ly, lz), q.setFromEuler(eul.set(rx, 0, 0)), one);
  out.multiplyMatrices(base, local); mesh.setMatrixAt(i, out);
}
let ai = 0, ri = 0;
std.forEach((s, i) => {
  s.k = i;
  put(I.cushion, i, s, 0, 0.47, -0.04, -0.04);
  put(I.back, i, s, 0, 0.92, 0.27, 0.2);
  put(I.head, i, s, 0, 1.33, 0.36, 0.2);
  put(I.arm, ai, s, -PITCH/2, 0.66, 0.02); put(I.post, ai, s, -PITCH/2, 0.3, 0.05); ai++;
  const blk = s.row.blocks[s.block];
  if (s.bi === blk.length - 1) { put(I.arm, ai, s, PITCH/2, 0.66, 0.02); put(I.post, ai, s, PITCH/2, 0.3, 0.05); ai++; }
});
I.arm.count = I.post.count = ai;
rec.forEach((s, i) => {
  s.k = i;
  put(I.rCush, i, s, 0, 0.42, -0.02);
  put(I.rBack, i, s, 0, 0.9, 0.36, 0.14);
  put(I.rFoot, i, s, 0, 0.24, -0.36);
  put(I.rArm, ri++, s, -REC_PITCH/2 + 0.02, 0.4, 0.04);
  const blk = s.row.blocks[s.block];
  if (s.bi === blk.length - 1) put(I.rArm, ri++, s, REC_PITCH/2 - 0.02, 0.4, 0.04);
});
I.rArm.count = ri;

const COL = {
  classic: new THREE.Color(0x2b2a2e), prime: new THREE.Color(0x353338), recliner: new THREE.Color(0x3a1d22),
  sel: new THREE.Color(0x23905f), hov: new THREE.Color(0x8c8a95), taken: new THREE.Color(0x0e0e11),
};
// 3D seat colour is derived from the same occupancy flags the seat map uses:
// sold seats go dark, selected seats green, hovered seats get a soft lift.
function paintSeats() {
  const hoverSet = new Set((state.hoverGroup || []).map(s => s.id));
  const selSet = new Set(state.sel);
  const c = new THREE.Color();
  seats.forEach(s => {
    if (s.taken) c.copy(COL.taken);
    else if (selSet.has(s.id)) c.copy(COL.sel);
    else if (hoverSet.has(s.id)) c.setRGB(1.3, 1.35, 1.3); // soft lift, reads clearly from the overview
    else c.copy(COL[s.cat]);
    const parts = s.rec ? [I.rCush, I.rBack, I.rFoot] : [I.cushion, I.back, I.head];
    parts.forEach(m => m.setColorAt(s.k, c));
  });
  [I.cushion, I.back, I.head, I.rCush, I.rBack, I.rFoot].forEach(m => m.instanceColor && (m.instanceColor.needsUpdate = true));
}
paintSeats();

/* ---------- audience silhouettes in sold seats ---------- */
// Built once with capacity for every seat; each occupancy refresh rewrites the
// matrices and sets `count`, so changing sold-seat counts never leaves stale
// instances behind and never adds new scene objects.
const AUD = (() => {
  const torso = new RoundedBoxGeometry(0.42, 0.55, 0.26, 3, 0.12);
  const headG = new THREE.SphereGeometry(0.11, 16, 12);
  const pm = new THREE.MeshStandardMaterial({ color:0x0d0d10, roughness:0.85 });
  const cap = seats.length;
  const tI = new THREE.InstancedMesh(torso, pm, cap);
  const hI = new THREE.InstancedMesh(headG, pm, cap);
  tI.castShadow = hI.castShadow = false; tI.receiveShadow = hI.receiveShadow = true;
  tI.frustumCulled = hI.frustumCulled = false;
  tI.count = hI.count = 0;
  scene.add(tI, hI);
  return { tI, hI, version: -1 };
})();
// Stable per-seat pseudo-random values: refreshing must not make the audience
// shuffle or change who is sitting where.
function seatHash(n) {
  let x = Math.imul(n, 2654435761) >>> 0;
  x ^= x >>> 15; x = Math.imul(x, 2246822519) >>> 0; x ^= x >>> 13;
  return x / 4294967296;
}
function rebuildAudience() {
  const { tI, hI } = AUD;
  let n = 0;
  soldSeats().forEach(s => {
    if (seatHash(s.idx * 3 + 1) >= 0.75) return; // roughly three-quarters of sold seats are occupied
    const lean = (seatHash(s.idx * 3 + 2) - 0.5) * 0.12;
    const sh = 0.94 + seatHash(s.idx * 3 + 3) * 0.14;
    const off = s.rec ? 0.05 : 0;
    base.compose(v3.set(s.x, s.y, s.z), q.setFromEuler(eul.set(0, s.yaw + lean, 0)), one);
    local.compose(v3.set(0, 0.84*sh + off, 0.12), q.setFromEuler(eul.set(0.1, 0, lean)), v3.clone().set(1, sh, 1));
    out.multiplyMatrices(base, local); tI.setMatrixAt(n, out);
    local.compose(v3.set(lean*0.4, 1.26*sh + off, 0.08), q.identity(), one);
    out.multiplyMatrices(base, local); hI.setMatrixAt(n, out);
    n++;
  });
  tI.count = hI.count = n;
  tI.instanceMatrix.needsUpdate = hI.instanceMatrix.needsUpdate = true;
}
rebuildAudience();
AUD.version = occupancy.version;
/**
 * Source-of-truth occupancy changed: refresh every 3D surface that depends on it.
 * Rebuilds the audience from the current sold seats (capacity is fixed, only the
 * instance count/matrices change, so repeated refreshes never leak objects) and
 * re-paints seat colours. Idempotent — calling it twice is a no-op visually.
 */
function syncOccupancy() {
  if (AUD.version !== occupancy.version) {
    AUD.version = occupancy.version;
    rebuildAudience();
  }
  if (viewSeat && viewSeat.some(s => s && s.taken)) setView(null);
  paintSeats();
}

/* ---------- post-processing ---------- */
// multisampled target: the composer bypasses the canvas' own antialiasing, so add MSAA here
const msaaTarget = new THREE.WebGLRenderTarget(innerWidth * renderer.getPixelRatio(), innerHeight * renderer.getPixelRatio(), { type: THREE.HalfFloatType, samples: IS_PHONE ? 4 : 8 });
const composer = new EffectComposer(renderer, msaaTarget);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.35, 0.4, 0.9);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const grade = new ShaderPass({
  uniforms: { tDiffuse:{ value:null }, t:{ value:0 }, vig:{ value:1.0 } },
  vertexShader:`varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
  fragmentShader:`uniform sampler2D tDiffuse; uniform float t; uniform float vig; varying vec2 vUv;
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)) + t) * 43758.5453); }
    void main(){
      vec2 uv = vUv; vec2 d = uv - .5;
      // tiny chromatic aberration at the edges
      float ca = dot(d,d) * .004;
      vec3 c = vec3(texture2D(tDiffuse, uv + d*ca).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - d*ca).b);
      c *= mix(1., smoothstep(.95, .25, length(d * vec2(1., .85))), vig);
      c += (h(uv * 900.) - .5) * .012;
      gl_FragColor = vec4(c, 1.);
    }`
});
composer.addPass(grade);

/* =========================================================
   CAMERA — overview / seat view / free look
   ========================================================= */
const SCREEN_C = new THREE.Vector3(0, SCR.y - 0.2, SCR.z);
const cam = {
  pos: new THREE.Vector3(-6.5, 6.6, ROOM.back - 0.8), look: new THREE.Vector3(0, 2.6, 4),
  tPos: new THREE.Vector3(), tLook: new THREE.Vector3(),
  yaw: 0, pitch: 0, tYaw: 0, tPitch: 0, offX: 0, tOffX: 0, offY: 0, tOffY: 0, fov: 52, tFov: 52,
};
function eyeOf(s) {
  // raised POV (~0.45 m above a seated eye) so headrests in front never clutter the view
  const e = new THREE.Vector3(s.x, s.y + (s.rec ? 1.5 : 1.6), s.z + (s.rec ? 0.2 : 0.12));
  return e;
}
// Aim so the screen's edges sit symmetrically in frame from any seat:
// look along the bisector of the directions to the left/right (and top/bottom) edges,
// not at the screen's centre point (which perspective pushes off-centre from side seats).
function framedLook(e) {
  const dir = (x, y) => new THREE.Vector3(x, y, SCR.z + x * x * 0.012).sub(e).normalize();
  const h = dir(-SCR.w/2, SCR.y).add(dir(SCR.w/2, SCR.y)).normalize();      // horizontal bisector
  const v = dir(0, SCR.y + SCR.h/2).add(dir(0, SCR.y - SCR.h/2)).normalize(); // vertical bisector
  const yaw = Math.atan2(h.x, -h.z);
  const pitch = Math.asin(THREE.MathUtils.clamp(v.y, -1, 1));
  const d = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
  return e.clone().add(d.multiplyScalar(10));
}
let viewSeat = null;
// Drop any seats that have since been sold, so neither the camera nor a
// re-entered preview can settle on an occupied seat.
function liveViewSeats(arr) {
  if (!arr) return null;
  const live = arr.filter(s => s && !s.taken);
  return live.length ? live : null;
}
const tw = { from: new THREE.Vector3(), t: 1, dur: 1.4, lift: 0 };
function setView(seatsArr) {
  tw.from.copy(cam.pos); tw.t = 0;
  _setView(liveViewSeats(seatsArr));
  const d = tw.from.distanceTo(cam.tPos);
  tw.dur = THREE.MathUtils.clamp(0.9 + d * 0.08, 0.9, 1.8);
  // arc up and over the seat rows when travelling between seats
  tw.lift = Math.min(1.8, d * 0.25);
}
function _setView(seatsArr) {
  if (seatsArr && seatsArr.length) {
    const e = new THREE.Vector3(); seatsArr.forEach(s => e.add(eyeOf(s))); e.divideScalar(seatsArr.length);
    cam.tPos.copy(e); cam.tLook.copy(framedLook(e));
    cam.tFov = 50; // tighter lens so the screen fills the frame
    viewSeat = seatsArr;
  } else {
    cam.tPos.set(0, 6.6, ROOM.back - 0.9); cam.tLook.set(0, 3.2, 3.5); cam.tFov = 54; // top centre of the hall
    viewSeat = null;
  }
}
cam.pos.set(0, 7.8, ROOM.back - 0.4); cam.look.set(0, 3, 0);
setView(null);

// drag to look
let drag = null, idleT = 0;
canvas.addEventListener('pointerdown', e => { drag = { x:e.clientX, y:e.clientY, yaw:cam.tYaw, pitch:cam.tPitch }; canvas.classList.add('drag'); canvas.setPointerCapture(e.pointerId); document.getElementById('look').classList.remove('show'); });
canvas.addEventListener('pointermove', e => {
  if (!drag) return;
  cam.tYaw = THREE.MathUtils.clamp(drag.yaw + (e.clientX - drag.x) * 0.0035, -1.1, 1.1);
  cam.tPitch = THREE.MathUtils.clamp(drag.pitch + (e.clientY - drag.y) * 0.0025, -0.5, 0.45);
});
const endDrag = () => { drag = null; canvas.classList.remove('drag'); idleT = 0; };
canvas.addEventListener('pointerup', endDrag); canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('dblclick', () => { cam.tYaw = cam.tPitch = 0; });

const MREGION = 0.38; // top share of a portrait phone screen showing 3D
function layoutOffset() {
  const narrow = innerWidth <= 860;
  if (state.mode === 'preview') { cam.tOffX = 0; cam.tOffY = 0; }
  else if (narrow && innerWidth < innerHeight) { cam.tOffX = 0; cam.tOffY = innerHeight * (1 - MREGION); }
  else if (narrow) { cam.tOffX = -Math.min(420, innerWidth * 0.52) / 2; cam.tOffY = 0; }
  else { cam.tOffX = -(440 + 32) / 2; cam.tOffY = 0; }
}
layoutOffset();

/* ---------- view quality (used to pick suggestions; never shown) ---------- */
function viewStats(arr) {
  const e = new THREE.Vector3(); arr.forEach(s => e.add(eyeOf(s))); e.divideScalar(arr.length);
  const dist = e.distanceTo(SCREEN_C);
  const hfov = 2 * Math.atan((SCR.w/2) / dist) * 180 / Math.PI;
  const off = Math.abs(Math.atan2(e.x, e.z - SCR.z)) * 180 / Math.PI;
  // THX-ish: ideal ~36–40° horizontal, centred
  // IMAX-size screen: an immersive ~52° horizontal view is ideal
  const fovScore = 1 - Math.min(1, Math.abs(hfov - 60) / 30);
  const angScore = 1 - Math.min(1, off / 25);
  const score = Math.round((fovScore * 0.65 + angScore * 0.35) * 100);
  return { dist, hfov, off, score };
}

/* =========================================================
   LOOP
   ========================================================= */
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight);
  camera.aspect = innerWidth / innerHeight; layoutOffset();
});
const clock = new THREE.Clock();
const lookV = new THREE.Vector3(), fwd = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(0,1,0);
let t0 = performance.now();
export function renderFrame(now) {
  const dt = Math.min(clock.getDelta(), 0.05);
  const k = 1 - Math.exp(-dt * 3.2), kf = 1 - Math.exp(-dt * 6);

  // idle drift back to centre when not dragging
  if (!drag) { idleT += dt; if (idleT > 4) { cam.tYaw *= 1 - dt * 0.8; cam.tPitch *= 1 - dt * 0.8; } }

  if (tw.t < 1) {
    tw.t = Math.min(1, tw.t + dt / tw.dur);
    const e = tw.t < .5 ? 4*tw.t**3 : 1 - (-2*tw.t + 2)**3 / 2; // easeInOutCubic
    cam.pos.lerpVectors(tw.from, cam.tPos, e);
    cam.pos.y += Math.sin(Math.PI * e) * tw.lift;
  } else cam.pos.copy(cam.tPos);
  cam.look.lerp(cam.tLook, k);
  cam.yaw += (cam.tYaw - cam.yaw) * kf; cam.pitch += (cam.tPitch - cam.pitch) * kf;
  cam.offX += (cam.tOffX - cam.offX) * k; cam.offY += (cam.tOffY - cam.offY) * k;
  cam.fov += (cam.tFov - cam.fov) * k;

  // subtle "breathing" handheld motion and slow orbit in overview
  const t = now / 1000;
  camera.position.copy(cam.pos);
  // overview: starts dead centre, then drifts gently to the right and back
  if (!viewSeat) camera.position.x += (1 - Math.cos(t * 0.15)) * 0.6;
  // direction with yaw/pitch offsets
  fwd.subVectors(cam.look, camera.position).normalize();
  fwd.applyAxisAngle(up, -cam.yaw);
  right.crossVectors(fwd, up).normalize();
  fwd.applyAxisAngle(right, -cam.pitch);
  lookV.copy(camera.position).add(fwd);
  camera.lookAt(lookV);
  // phones: in portrait map mode only the top band shows 3D, so widen the full
  // frustum so that band itself sees a normal ~cam.fov; in portrait preview, keep the screen in frame
  let fTarget = cam.fov;
  const narrowP = innerWidth <= 860 && innerWidth < innerHeight;
  if (narrowP && state.mode === 'map') fTarget = Math.min(150, 2 * Math.atan(Math.tan(cam.fov * Math.PI / 360) / MREGION) * 180 / Math.PI);
  else if (narrowP) fTarget = Math.max(cam.fov, 84);
  cam.ff = cam.ff === undefined ? fTarget : cam.ff + (fTarget - cam.ff) * k;
  camera.fov = cam.ff;
  camera.setViewOffset(innerWidth, innerHeight, cam.offX, cam.offY * 0.5, innerWidth, innerHeight);
  camera.updateProjectionMatrix();

  grade.uniforms.t.value = 1.0;
  composer.render();
}

export const getViewSeat = () => viewSeat;
export { SCR, ROOM, scene, screenCanvas, sctx, screenTex, screenLight, paintSeats, cam, setView, layoutOffset, viewStats, eyeOf, syncOccupancy };
