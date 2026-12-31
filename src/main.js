import * as THREE from 'three';
import { createSceneEnv } from './scene-env.js';
import { createBattleWorld } from './battle-core.js';
import { buildTerrainWorld } from './terrain.js';
import { createTankTemplate, spawnTankInstance } from './fleet-tank.js';
import { buildFleetCarrier } from './fleet-carrier.js';
import { createAircraft } from './aircraft.js';
import { createAircraftMaterials } from './ship-materials.js';
import { BattleFX } from './battle-fx.js';
import { CarrierWakes } from './wake.js';
import { BattleAudio } from './sound.js';
import { createMinimapController } from './hud-map.js';
import { createUIRenderer } from './ui-labels.js';
import { terrainHeight, isTankLand } from './terrain-math.js';
import { shipLocalToWorld } from './battle-math.js';

void (0);

const $ = (id) => document.getElementById(id);
const canvas = $('sceneCanvas');
const isCoarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
const isSmallScreen = window.innerWidth <= 900;

const env = createSceneEnv(canvas);
const { renderer, scene, camera, controls, foamTex, waterMat } = env;

const world = createBattleWorld({ seed: 20261230 });
const state = {
  cameraMode: 'command',
  cleanView: false,
  showHp: true,
  strikeSize: 4,
  flagshipId: 'CV-19',
  gunnerView: false,
  armMode: null, // 'strike' | 'move' | 'fleetMove' | null
  manualMode: false,
  panelOpen: !isSmallScreen,
  waveWire: false,
  landWire: false,
  tankCamYawOffset: 0,
  tankCamPitchOffset: 0.36,
  jetCamMode: 'chase',
  lastFrameMs: performance.now(),
  fps: 60,
  renderMsAvg: 16,
  jetFireTimer: 0,
  bowSprayTimer: 0,
  hoveredUnit: null,
  followPendingPlayer: false,
  pendingReturnWatchJetId: null
};

// Build world models
const terrainWorld = buildTerrainWorld(scene, world.structures);
world.tankGroundOffsetY = -0.55;
const tankTemplate = createTankTemplate();
world.tankGroundOffsetY = tankTemplate.groundOffsetY;
const aircraftMats = createAircraftMaterials();

const carrierViews = new Map();
for (const c of world.carriers) {
  const built = buildFleetCarrier({ hullNumber: c.hullNumber, name: c.name });
  scene.add(built.root);
  carrierViews.set(c.id, built);
}

const fx = new BattleFX(scene);
const wakes = new CarrierWakes(scene, foamTex, world.carriers);
const audio = new BattleAudio();
const ui = createUIRenderer({});

const tankVisuals = new Map();
const jetVisuals = new Map();

function clearTankVisuals() {
  for (const v of tankVisuals.values()) {
    scene.remove(v.root);
    if (v.bodyMat) v.bodyMat.dispose();
  }
  tankVisuals.clear();
}

function clearJetVisuals() {
  for (const v of jetVisuals.values()) {
    scene.remove(v.ac.group);
    v.ac.group.traverse((o) => { if (o.isMesh && o.geometry) o.geometry.dispose(); });
    if (v.ownBodyMat) v.ownBodyMat.dispose();
  }
  jetVisuals.clear();
}

function syncTankVisuals() {
  const seen = new Set();
  for (const t of world.tanks) {
    seen.add(t.id);
    let v = tankVisuals.get(t.id);
    if (!v) {
      v = spawnTankInstance(tankTemplate, t.team);
      v._baseBarrelZ = v.barrelGroup.position.z;
      v._baseTurretY = v.turretGroup.position.y;
      v._scale = 1.25;
      v.root.scale.setScalar(v._scale);
      v._wasAlive = true;
      scene.add(v.root);
      tankVisuals.set(t.id, v);
    }
    v.root.visible = true;
    v.root.position.set(t.x, t.y - v.groundOffsetY * v._scale, t.z);
    v.root.rotation.set(-t.pitch, t.heading, t.roll, 'YXZ');
    v.turretGroup.rotation.y = t.turretYaw;
    v.barrelGroup.rotation.x = -t.barrelPitch;
    v.barrelGroup.position.z = v._baseBarrelZ - t.recoil * 0.52;
    if (t.alive !== v._wasAlive) {
      v.setDestroyed(!t.alive);
      v._wasAlive = t.alive;
    }
    if (!t.alive) {
      v.turretGroup.rotation.z = 0.16;
      v.turretGroup.position.y = v._baseTurretY + 0.14;
    } else {
      v.turretGroup.rotation.z = 0;
      v.turretGroup.position.y = v._baseTurretY;
    }
  }
  for (const [id, v] of tankVisuals) {
    if (!seen.has(id)) {
      scene.remove(v.root);
      if (v.bodyMat) v.bodyMat.dispose();
      tankVisuals.delete(id);
    }
  }
}

function syncCarrierVisuals(dt) {
  for (const c of world.carriers) {
    const cv = carrierViews.get(c.id);
    if (!cv) continue;
    cv.root.position.set(c.x, c.heave, c.z);
    cv.root.rotation.set(-c.pitch, c.heading, c.roll, 'YXZ');
    if (cv.radarGroup) cv.radarGroup.rotation.y += dt * 0.85;
    if (cv.jbdGroups) cv.jbdGroups.forEach((g, i) => { g.rotation.x = c.jbd[i] || 0; });
  }
}

function syncJetVisuals(dt) {
  const active = new Set();
  for (const j of world.jets) {
    active.add(j.id);
    let v = jetVisuals.get(j.id);
    if (!v) {
      let ownMat = null;
      let mats = aircraftMats;
      if (j.team === 'red') {
        ownMat = aircraftMats.bodyMat.clone();
        ownMat.color.setHex(0xf4b0a0); // warm hostile tint distinguishes raiders from cool-grey friendly jets
        mats = { ...aircraftMats, bodyMat: ownMat };
      }
      const ac = createAircraft('fighter', mats, { code: j.code });
      ac.group.traverse((o) => {
        if (o.isMesh) {
          o.castShadow = o.material === mats.bodyMat;
          o.receiveShadow = false;
        }
      });
      scene.add(ac.group);
      v = { ac, code: j.code, ownBodyMat: ownMat };
      jetVisuals.set(j.id, v);
    }
    if (v.code !== j.code) {
      // Keep matching nose number decal (rare since each jet has fixed id/code)
      v.code = j.code;
    }
    const ac = v.ac;
    ac.group.position.set(j.x, j.y, j.z);
    ac.group.rotation.set(-j.pitch, j.heading, -j.bank, 'YXZ');
    ac.setPose({
      wingFold: j.wingFold,
      gear: j.gear,
      hook: j.hook,
      afterburner: j.afterburner,
      pitchCtrl: j.pitch > 0.05 ? 0.4 : j.pitch < -0.05 ? -0.4 : 0
    });
    ac.group.updateMatrixWorld(true);
    void dt;
  }
  for (const [id, v] of jetVisuals) {
    if (!active.has(id)) {
      scene.remove(v.ac.group);
      v.ac.group.traverse((o) => { if (o.isMesh && o.geometry) o.geometry.dispose(); });
    if (v.ownBodyMat) v.ownBodyMat.dispose();
      jetVisuals.delete(id);
    }
  }
}

// Input state
const keys = new Set();
const virtualKeys = new Set();
const hasKey = (c) => keys.has(c) || virtualKeys.has(c);
let pointerInfo = null;
let lastPointerPos = { x: 0, y: 0 };
const mouseNDC = new THREE.Vector2();
const raycaster = new THREE.Raycaster();
let selectedTankIds = [];
let selectedEnemyKey = null;

// Drive pad for touch / mobile driving & flying
const drivePad = document.createElement('div');
drivePad.className = 'drive-pad';
drivePad.id = 'drivePad';
drivePad.innerHTML = '<button type="button" data-key="KeyW" aria-label="前进/爬升">▲</button><button type="button" data-key="KeyA" aria-label="左转">◀</button><button type="button" data-key="KeyS" aria-label="后退/俯冲">▼</button><button type="button" data-key="KeyD" aria-label="右转">▶</button><button type="button" class="free-extra" data-key="KeyE" aria-label="镜头上升">升</button><button type="button" class="free-extra" data-key="KeyQ" aria-label="镜头下降">降</button>';
document.body.appendChild(drivePad);
drivePad.querySelectorAll('button').forEach((b) => {
  const code = b.dataset.key;
  const release = () => { virtualKeys.delete(code); b.classList.remove('pressed'); };
  b.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    try { b.setPointerCapture(e.pointerId); } catch (_) {}
    virtualKeys.add(code);
    b.classList.add('pressed');
  });
  b.addEventListener('pointerup', (e) => { e.preventDefault(); release(); });
  b.addEventListener('pointercancel', release);
  b.addEventListener('lostpointercapture', release);
  b.addEventListener('contextmenu', (e) => e.preventDefault());
});

// Raycast ground/water surface by marching against unified terrain height
function raycastRayGround(origin, dir, maxDist = 7000) {
  let tPrev = 1;
  let pPrev = origin.clone().addScaledVector(dir, tPrev);
  let wasAboveLand = pPrev.y > terrainHeight(pPrev.x, pPrev.z);
  for (let t = 8; t < maxDist; t += t < 500 ? 5 : 14) {
    const px = origin.x + dir.x * t, py = origin.y + dir.y * t, pz = origin.z + dir.z * t;
    const th = terrainHeight(px, pz);
    const surface = Math.max(th, 0); // land or sea surface at 0
    const above = py > surface;
    if (!above && (wasAboveLand || py <= th)) {
      // Bisect refinement
      let lo = tPrev, hi = t;
      for (let i = 0; i < 12; i++) {
        const mid = 0.5 * (lo + hi);
        const mx = origin.x + dir.x * mid, my = origin.y + dir.y * mid, mz = origin.z + dir.z * mid;
        if (my > Math.max(terrainHeight(mx, mz), 0)) lo = mid; else hi = mid;
      }
      const tf = 0.5 * (lo + hi);
      const fx = origin.x + dir.x * tf, fz = origin.z + dir.z * tf;
      const fh = terrainHeight(fx, fz);
      const inWater = fh < 0;
      return { x: fx, y: inWater ? Math.min(0, fh) : fh, z: fz, inWater };
    }
    wasAboveLand = above;
    tPrev = t; pPrev.set(px, py, pz);
  }
  return null;
}

function raycastScreenGround(sx, sy) {
  const rect = canvas.getBoundingClientRect();
  mouseNDC.set(((sx - rect.left) / rect.width) * 2 - 1, -((sy - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(mouseNDC, camera);
  return raycastRayGround(raycaster.ray.origin, raycaster.ray.direction);
}

// Screen-space unit picking (fast and touch friendly)
function pickUnitAtScreen(sx, sy) {
  const rect = canvas.getBoundingClientRect();
  const px = sx - rect.left, py = sy - rect.top;
  const w = rect.width, h = rect.height;
  let best = null, bestScore = 1e9;
  const v = new THREE.Vector3();
  for (const t of world.tanks) {
    if (!t.alive) continue;
    v.set(t.x, t.y + 1.8, t.z).project(camera);
    if (v.z < -1 || v.z > 1) continue;
    const sxT = (v.x * 0.5 + 0.5) * w, syT = (-v.y * 0.5 + 0.5) * h;
    const d = Math.hypot(sxT - px, syT - py);
    const distCam = camera.position.distanceTo(new THREE.Vector3(t.x, t.y, t.z));
    const rad = Math.min(46, Math.max(20, 12 + 18000 / Math.max(40, distCam)));
    if (d < rad) {
      const score = d + v.z * 6 - (t.team === 'red' ? 0 : 1.5);
      if (score < bestScore) { bestScore = score; best = { kind: 'tank', id: t.id, ref: t, team: t.team, x: t.x, y: t.y, z: t.z }; }
    }
  }
  if (best) return best;
  for (const s of world.structures) {
    if (!s.alive) continue;
    v.set(s.x, s.y + s.h * 0.5, s.z).project(camera);
    if (v.z < -1 || v.z > 1) continue;
    const sxT = (v.x * 0.5 + 0.5) * w, syT = (-v.y * 0.5 + 0.5) * h;
    const d = Math.hypot(sxT - px, syT - py);
    const distCam = camera.position.distanceTo(new THREE.Vector3(s.x, s.y, s.z));
    const rad = Math.min(52, Math.max(22, 14 + s.radius * 18000 / Math.max(80, distCam) / 18));
    if (d < rad) {
      const score = d + 8;
      if (score < bestScore) { bestScore = score; best = { kind: 'structure', id: s.id, key: `structure:${s.id}`, ref: s, team: s.team, x: s.x, y: s.y, z: s.z }; }
    }
  }
  if (best) return best;
  raycaster.setFromCamera(mouseNDC.set((px / w) * 2 - 1, -(py / h) * 2 + 1), camera);
  for (const c of world.carriers) {
    const dist = raycaster.ray.distanceToPoint(new THREE.Vector3(c.x, c.heave + 12, c.z));
    if (dist < 115) return { kind: 'carrier', id: c.id, ref: c, team: 'blue', x: c.x, y: c.heave, z: c.z };
  }
  return null;
}

function updateFlagshipUI() {
  document.querySelectorAll('[data-flagship]').forEach((b) => b.classList.toggle('active', b.dataset.flagship === state.flagshipId));
}

function setCameraMode(mode, opts = {}) {
  if (mode !== 'free' && state.cameraMode !== 'free') state.prevNonFreeMode = mode;
  else if (state.cameraMode === 'free' && mode !== 'free') state.prevNonFreeMode = state.prevNonFreeMode || 'command';
  state.cameraMode = mode;
  if (mode !== 'jet') { world.jetInput.pitch = 0; world.jetInput.turn = 0; }
  if (mode !== 'tank') { world.tankInput.throttle = 0; world.tankInput.steer = 0; world.tankInput.firing = false; }
  state.armMode = null;
  updateArmBanner();
  controls.enableDamping = mode === 'command' || mode === 'fleet';
  if (mode === 'free') {
    controls.enabled = false;
    // Inherit exact current viewing direction so camera never jumps on entry
    const dir = camera.getWorldDirection(new THREE.Vector3());
    const pitch = Math.asin(Math.max(-1, Math.min(1, dir.y)));
    const yaw = Math.atan2(-dir.x, -dir.z);
    state.freeCam = { yaw, pitch, vx: 0, vy: 0, vz: 0 };
    if (opts && opts.pos) camera.position.set(opts.pos.x, opts.pos.y, opts.pos.z);
    if (!state.prevNonFreeMode || state.prevNonFreeMode === 'free') state.prevNonFreeMode = 'command';
  } else if (mode === 'command') {
    controls.enabled = true;
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  } else if (mode === 'fleet') {
    controls.enabled = true;
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    const cid = opts.carrierId || state.flagshipId;
    state.flagshipId = cid;
    updateFlagshipUI();
    const c = world.carriers.find((cv) => cv.id === cid) || world.carriers[0];
    if (c) {
      controls.target.set(c.x, c.heave + 16, c.z);
      camera.position.set(c.x + 270, c.heave + 170, c.z + 330);
      controls.update();
      state._fleetPrev = { x: c.x, z: c.z };
    }
  } else if (mode === 'tank') {
    controls.enabled = false;
    let target = null;
    if (opts.tankId) target = world.tanks.find((t) => t.id === opts.tankId && t.alive && t.team === 'blue') || null;
    if (!target && world.playerTankId) target = world.tanks.find((t) => t.id === world.playerTankId && t.alive) || null;
    if (!target) target = world.tanks.find((t) => t.alive && t.team === 'blue') || null;
    if (target) {
      world.enterTankControl(target.id);
      selectedTankIds = [target.id];
      state.tankCamYawOffset = 0;
      snapCameraToTank();
    }
  } else if (mode === 'jet') {
    controls.enabled = false;
    let jet = null;
    if (opts.jetId) jet = world.jets.find((j) => j.id === opts.jetId) || null;
    if (!jet && !opts.pendingPlayer && world.playerJetId) jet = world.jets.find((j) => j.id === world.playerJetId) || null;
    if (!jet && !opts.pendingPlayer) {
      jet = world.jets.find((j) => j.y > 25 || j.state === 'catPre' || j.state === 'catRun') || null;
    }
    if (jet) {
      const controlled = world.enterJetControl(jet.id);
      if (controlled) world.playerJetId = controlled.id;
      state.followPendingPlayer = false;
      snapCameraToJet();
    } else {
      // No flying jet yet: ensure exactly one queued player launch, then follow explicit playerJetId once spawned
      const alreadyQueued = world.launchQueue.some((t) => t.playerControlled);
      if (opts.launchNewPlayer || (!alreadyQueued && !world.playerJetId)) {
        world.launchPlayerJet(state.flagshipId);
      }
      state.followPendingPlayer = true;
      snapCameraToJet();
    }
  }
  if (opts.switchFocus) {
    controls.target.set(opts.switchFocus.x, opts.switchFocus.y, opts.switchFocus.z);
  }
  return getPlayerJet();
}

function getPlayerJet() {
  return world.playerJetId ? world.jets.find((j) => j.id === world.playerJetId) || null : null;
}

function segmentClearFraction(tx, ty, tz, cx, cy, cz) {
  for (let i = 3; i <= 20; i++) {
    const f = i / 20;
    const x = tx + (cx - tx) * f, y = ty + (cy - ty) * f, z = tz + (cz - tz) * f;
    let blocked = false;
    for (const s of world.structures) {
      if (!s.alive) continue;
      if (Math.abs(x - s.x) < s.w * 0.5 + 3.5 && Math.abs(z - s.z) < s.d * 0.5 + 3.5 && y < s.y + s.h + 3.5) { blocked = true; break; }
    }
    if (!blocked && y < terrainHeight(x, z) + 2.0) blocked = true;
    if (blocked) return Math.max(0.22, (i - 2) / 20);
  }
  return 1;
}

function computeTankChasePose(t) {
  const yaw = t.heading + t.turretYaw * 0.35 + state.tankCamYawOffset;
  const dist = 38;
  const ax = t.x, ay = t.y + 3.5, az = t.z;
  let dx = -Math.sin(yaw) * dist, dz = -Math.cos(yaw) * dist;
  let dy = (13.5 + Math.sin(state.tankCamPitchOffset) * 10);
  const cf = segmentClearFraction(ax, ay, az, ax + dx, ay + dy, az + dz);
  dx *= cf; dy *= cf; dz *= cf;
  const camX = ax + dx, camZ = az + dz;
  const camY = Math.max(ay + dy, terrainHeight(camX, camZ) + 4.2);
  return { camX, camY, camZ, target: new THREE.Vector3(t.x, t.y + 3.1, t.z) };
}

function snapCameraToTank() {
  const t = world.tanks.find((x) => x.id === world.playerTankId && x.alive);
  if (!t) return;
  const p = computeTankChasePose(t);
  camera.position.set(p.camX, p.camY, p.camZ);
  controls.target.copy(p.target);
  camera.up.set(0, 1, 0);
  camera.lookAt(controls.target);
}

function computeJetChasePose(j) {
  const h = j.heading;
  const sh = Math.sin(h), ch = Math.cos(h);
  const camX = j.x - sh * 28, camZ = j.z - ch * 28;
  const camY = Math.max(j.y + 8.4, terrainHeight(camX, camZ) + 6.0);
  return { pos: new THREE.Vector3(camX, camY, camZ), look: new THREE.Vector3(j.x + sh * 32, j.y + 2.2 + Math.sin(j.pitch) * 10, j.z + ch * 32) };
}

function jetPose(j) {
  const m = new THREE.Matrix4();
  const e = new THREE.Euler(-j.pitch, j.heading, -j.bank, 'YXZ');
  m.makeRotationFromEuler(e);
  return m;
}

function snapCameraToJet() {
  const j = getPlayerJet();
  if (!j) {
    const c = world.carriers.find((cv) => cv.id === state.flagshipId) || world.carriers[0];
    camera.position.set(c.x + 120, c.heave + 85, c.z + 170);
    controls.target.set(c.x, c.heave + 22, c.z);
    camera.lookAt(controls.target);
    return;
  }
  const p = computeJetChasePose(j);
  camera.position.copy(p.pos);
  controls.target.copy(p.look);
  camera.up.set(0, 1, 0);
  camera.lookAt(controls.target);
}

function updateCamera(dt) {
  const mode = state.cameraMode;
  if (mode === 'command') {
    controls.enabled = true;
    // Free WASD / arrow-key ground-plane pan of both camera and orbit target
    const fwdX = controls.target.x - camera.position.x, fwdZ = controls.target.z - camera.position.z;
    const fl = Math.hypot(fwdX, fwdZ) || 1;
    const fx = fwdX / fl, fz = fwdZ / fl;
    const rx = -fz, rz = fx; // camera right in XZ
    const moveF = (hasKey('KeyW') || hasKey('ArrowUp') ? 1 : 0) - (hasKey('KeyS') || hasKey('ArrowDown') ? 1 : 0);
    const moveR = (hasKey('KeyD') || hasKey('ArrowRight') ? 1 : 0) - (hasKey('KeyA') || hasKey('ArrowLeft') ? 1 : 0);
    const lift = (hasKey('KeyE') ? 1 : 0) - (hasKey('KeyQ') ? 1 : 0);
    if (moveF !== 0 || moveR !== 0 || lift !== 0) {
      let mx = fx * moveF + rx * moveR, mz = fz * moveF + rz * moveR;
      const ml = Math.hypot(mx, mz);
      if (ml > 1) { mx /= ml; mz /= ml; }
      const boost = (hasKey('ShiftLeft') || hasKey('ShiftRight')) ? 2.6 : 1;
      const panSpeed = Math.max(40, camera.position.distanceTo(controls.target) * 0.6) * boost;
      const dx = mx * panSpeed * dt, dy = lift * panSpeed * dt, dz = mz * panSpeed * dt;
      camera.position.x += dx; camera.position.y += dy; camera.position.z += dz;
      controls.target.x += dx; controls.target.y += dy; controls.target.z += dz;
    }
    controls.update();
    // Prevent camera dipping underground
    const groundAtCam = terrainHeight(camera.position.x, camera.position.z);
    if (camera.position.y < Math.max(groundAtCam, 0) + 5) camera.position.y = Math.max(groundAtCam, 0) + 5;
  } else if (mode === 'free') {
    controls.enabled = false;
    const fc = state.freeCam || { yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0 };
    state.freeCam = fc;
    // Keyboard look assist via arrow keys is optional; WASD flies along view direction
    const arrowYaw = (hasKey('ArrowLeft') ? 1 : 0) - (hasKey('ArrowRight') ? 1 : 0);
    const arrowPitch = (hasKey('ArrowUp') ? 1 : 0) - (hasKey('ArrowDown') ? 1 : 0);
    fc.yaw += arrowYaw * 1.2 * dt;
    fc.pitch = Math.max(-1.48, Math.min(1.48, fc.pitch + arrowPitch * 0.9 * dt));
    camera.up.set(0, 1, 0);
    camera.rotation.set(fc.pitch, fc.yaw, 0, 'YXZ');

    const cp = Math.cos(fc.pitch), sp = Math.sin(fc.pitch);
    // Three camera looks along -Z: forward vector = (-sin(yaw)*cos(p), sin(p), -cos(yaw)*cos(p))
    const fX = -Math.sin(fc.yaw) * cp, fY = sp, fZ = -Math.cos(fc.yaw) * cp;
    const rX = Math.cos(fc.yaw), rZ = -Math.sin(fc.yaw); // horizontal right

    const moveF = (hasKey('KeyW') ? 1 : 0) - (hasKey('KeyS') ? 1 : 0);
    const moveR = (hasKey('KeyD') ? 1 : 0) - (hasKey('KeyA') ? 1 : 0);
    const moveUp = (hasKey('KeyE') || hasKey('Space') ? 1 : 0) - (hasKey('KeyQ') || hasKey('KeyC') || hasKey('ControlLeft') || hasKey('ControlRight') ? 1 : 0);
    const boost = (hasKey('ShiftLeft') || hasKey('ShiftRight')) ? 3.2 : 1;
    const spd = 95 * boost;
    let tvx = (fX * moveF + rX * moveR) * spd;
    let tvy = (fY * moveF + moveUp * 0.85) * spd;
    let tvz = (fZ * moveF + rZ * moveR) * spd;
    const tl = Math.hypot(tvx, tvy, tvz);
    const cap = spd * 1.3;
    if (tl > cap && tl > 1e-4) { tvx = (tvx / tl) * cap; tvy = (tvy / tl) * cap; tvz = (tvz / tl) * cap; }
    const k = 1 - Math.exp(-dt * 10);
    fc.vx += (tvx - fc.vx) * k;
    fc.vy += (tvy - fc.vy) * k;
    fc.vz += (tvz - fc.vz) * k;
    camera.position.x += fc.vx * dt;
    camera.position.y += fc.vy * dt;
    camera.position.z += fc.vz * dt;
    // Soft ground / sea floor so you never clip underground
    const floorY = Math.max(terrainHeight(camera.position.x, camera.position.z), 0) + 2.5;
    if (camera.position.y < floorY) { camera.position.y = floorY; if (fc.vy < 0) fc.vy = 0; }
    // Keep orbit target just ahead of view for smooth transition back to command mode
    controls.target.set(camera.position.x + fX * 60, camera.position.y + fY * 60, camera.position.z + fZ * 60);
  } else if (mode === 'fleet') {
    const c = world.carriers.find((cv) => cv.id === state.flagshipId) || world.carriers[0];
    if (c) {
      if (state._fleetPrev) {
        const dx = c.x - state._fleetPrev.x, dz = c.z - state._fleetPrev.z;
        camera.position.x += dx; camera.position.z += dz;
        controls.target.x += dx; controls.target.z += dz;
      }
      state._fleetPrev = { x: c.x, z: c.z };
      // Keep target gently anchored near deck height of carrier
      controls.target.y += (c.heave + 16 - controls.target.y) * Math.min(1, dt * 2);
    }
    controls.enabled = true;
    controls.update();
  } else if (mode === 'tank') {
    controls.enabled = false;
    let t = world.playerTankId ? world.tanks.find((x) => x.id === world.playerTankId && x.alive) : null;
    if (!t) {
      const nxt = world.selectNextBlueTank(state._lastPlayerTankId || null);
      if (nxt) {
        world.enterTankControl(nxt.id);
        t = nxt;
        selectedTankIds = [nxt.id];
        ui.showToast(`原座驾已损失，自动切换至 ${nxt.code}`);
      }
    }
    if (t) {
      state._lastPlayerTankId = t.id;
      if (state.gunnerView) {
        const yawW = t.heading + t.turretYaw;
        const cp = Math.cos(t.barrelPitch), sp = Math.sin(t.barrelPitch);
        const dir = new THREE.Vector3(Math.sin(yawW) * cp, sp, Math.cos(yawW) * cp);
        const eye = new THREE.Vector3(t.x + Math.sin(yawW) * 2.6, t.y + 3.25, t.z + Math.cos(yawW) * 2.6);
        camera.position.copy(eye);
        camera.up.set(0, 1, 0);
        camera.lookAt(eye.clone().addScaledVector(dir, 300));
      } else {
        const p = computeTankChasePose(t);
        const k = 1 - Math.exp(-dt * 8);
        camera.position.lerp(new THREE.Vector3(p.camX, p.camY, p.camZ), k);
        controls.target.lerp(p.target, Math.min(1, k * 1.4));
        camera.up.set(0, 1, 0);
        camera.lookAt(controls.target);
      }
    }
  } else if (mode === 'jet') {
    controls.enabled = false;
    if (state.followPendingPlayer) {
      const pj = getPlayerJet();
      if (pj) {
        state.followPendingPlayer = false;
        world.enterJetControl(pj.id);
        snapCameraToJet();
      }
    }
    const j = getPlayerJet();
    if (j) {
      const m = jetPose(j);
      if (state.jetCamMode === 'cockpit' && j.state === 'player') {
        const eyeLocal = new THREE.Vector3(0, 2.05, 3.9);
        eyeLocal.applyMatrix4(m).add(new THREE.Vector3(j.x, j.y, j.z));
        const fwd = new THREE.Vector3(0, 0, 100).applyMatrix4(m).add(eyeLocal);
        const up = new THREE.Vector3(0, 1, 0).applyMatrix4(m);
        camera.position.copy(eyeLocal);
        camera.up.copy(up);
        camera.lookAt(fwd);
      } else {
        const p = computeJetChasePose(j);
        camera.position.lerp(p.pos, 1 - Math.exp(-dt * 8));
        controls.target.lerp(p.look, 1 - Math.exp(-dt * 11));
        camera.up.set(0, 1, 0);
        camera.lookAt(controls.target);
      }
    } else {
      // Player jet finished recovery: follow home carrier deck for context, do NOT latch onto random parked planes
      const c = world.carriers.find((cv) => cv.id === state.flagshipId) || world.carriers[0];
      if (c) {
        const des = new THREE.Vector3(c.x + 110, c.heave + 95, c.z + 170);
        camera.position.lerp(des, 1 - Math.exp(-dt * 2));
        controls.target.lerp(new THREE.Vector3(c.x, c.heave + 22, c.z), 1 - Math.exp(-dt * 3));
        camera.up.set(0, 1, 0);
        camera.lookAt(controls.target);
      }
    }
  }
  drivePad.classList.toggle('visible', (mode === 'tank' || mode === 'jet' || mode === 'free') && Boolean(isCoarse || isSmallScreen || state.forceDrivePad));
  drivePad.classList.toggle('free-mode', mode === 'free');
}

function updateArmBanner() {
  const el = $('modeHint');
  if (!state.armMode) { el.classList.add('hidden'); return; }
  const texts = {
    strike: '点击海面/陆地任意位置或敌方目标，呼叫多航母舰载机空袭该点',
    move: '点击陆地位置，蓝军坦克编队将机动至该处',
    fleetMove: '点击海面位置，航母编队将转进至该深水锚区'
  };
  $('modeHintText').textContent = texts[state.armMode] || '';
  el.classList.remove('hidden');
}

function executeArmedAt(sx, sy, groundPtOverride = null) {
  const mode = state.armMode;
  if (!mode) return false;
  const u = mode === 'strike' ? pickUnitAtScreen(sx, sy) : null;
  let gp = groundPtOverride || raycastScreenGround(sx, sy);
  if (u && u.team === 'red') gp = { x: u.x, y: u.y, z: u.z };
  if (!gp && !groundPtOverride) return false;
  state.armMode = null;
  updateArmBanner();
  if (mode === 'strike') {
    world.callAirstrike(gp.x, gp.z, state.strikeSize);
    ui.showToast(`已向 (${gp.x.toFixed(0)}, ${gp.z.toFixed(0)}) 呼叫 ${state.strikeSize} 机联合空袭`);
  } else if (mode === 'move') {
    const r = world.orderMoveTanks(selectedTankIds, gp.x, gp.z);
    selectedTankIds = world.tanks.filter((t) => t.alive && selectedTankIds.includes(t.id)).map((t) => t.id);
    ui.showToast(`蓝军 ${r.count} 辆坦克向目标地域机动`);
  } else if (mode === 'fleetMove') {
    world.orderFleetMove(gp.x, gp.z);
    ui.showToast('航母编队转向目标锚区海域');
  }
  return true;
}

function handleCommandLeftTap(sx, sy, shiftKey) {
  if (state.armMode) { executeArmedAt(sx, sy); return; }
  const u = pickUnitAtScreen(sx, sy);
  const now = performance.now();
  if (u && u.kind === 'tank') {
    if (u.team === 'blue') {
      // Double-tap a friendly tank enters driving mode
      if (!shiftKey && state._lastTapTankId === u.id && now - (state._lastTapTime || 0) < 360) {
        enterTankMode(u.id);
        state._lastTapTankId = null;
        return;
      }
      state._lastTapTankId = u.id; state._lastTapTime = now;
      if (shiftKey) {
        if (selectedTankIds.includes(u.id)) selectedTankIds = selectedTankIds.filter((id) => id !== u.id);
        else selectedTankIds.push(u.id);
      } else selectedTankIds = [u.id];
      selectedEnemyKey = null;
    } else {
      selectedEnemyKey = `tank:${u.id}`;
      if (!shiftKey) selectedTankIds = [];
    }
    return;
  }
  if (u && u.kind === 'structure') {
    if (u.team === 'red') {
      selectedEnemyKey = u.key;
      if (!shiftKey) selectedTankIds = [];
    } else if (!shiftKey) {
      selectedEnemyKey = null;
      selectedTankIds = [];
    }
    return;
  }
  if (u && u.kind === 'carrier') {
    state.flagshipId = u.id;
    updateFlagshipUI();
    ui.showToast(`已选旗舰 CV-${u.ref.hullNumber}「${u.ref.name}」（点击「舰队跟拍」近距离观察）`);
    return;
  }
  if (!shiftKey) { selectedTankIds = []; selectedEnemyKey = null; }
}

function handleRightTap(sx, sy) {
  if (state.cameraMode !== 'command' && state.cameraMode !== 'free') return;
  const u = pickUnitAtScreen(sx, sy);
  if (u && u.team === 'red') {
    selectedEnemyKey = u.kind === 'tank' ? `tank:${u.id}` : u.key;
    world.callAirstrike(u.x, u.z, state.strikeSize);
    ui.showToast(`右键锁定敌目标：已呼叫 ${state.strikeSize} 机空袭！`);
    return;
  }
  const gp = raycastScreenGround(sx, sy);
  if (!gp) return;
  if (gp.inWater || gp.y < 0.2) {
    world.orderFleetMove(gp.x, gp.z);
    ui.showToast('航母编队转进目标海域（陆战坦克留在岸上）');
  } else {
    const aliveSel = selectedTankIds.filter((id) => world.tanks.some((t) => t.id === id && t.alive));
    if (!aliveSel.length) selectedTankIds = world.tanks.filter((t) => t.alive && t.team === 'blue').map((t) => t.id);
    const r = world.orderMoveTanks(selectedTankIds, gp.x, gp.z);
    if (r.count) ui.showToast(`已向 ${r.count} 辆蓝军坦克下达地面机动令`);
  }
}

function enterTankMode(tankId = null) {
  setCameraMode('tank', { tankId });
  const t = world.playerTankId ? world.tanks.find((x) => x.id === world.playerTankId) : null;
  if (t) ui.showToast(`已接管蓝军坦克 ${t.code}：W/S 驾驶、A/D 转向、左键或空格开炮`);
}

function firePlayerMissileNow() {
  const gp = raycastScreenGround(window.innerWidth * 0.5, window.innerHeight * 0.5) || (() => {
    const j = getPlayerJet();
    return j ? { x: j.x + Math.sin(j.heading) * 420, z: j.z + Math.cos(j.heading) * 420 } : { x: -300, z: 0 };
  })();
  const r = world.fireAirMissile(gp.x, gp.z, { fromJetId: getPlayerJet() ? getPlayerJet().id : null });
  if (r.mode === 'missile') ui.showToast('空地导弹已发射！');
  else if (r.mode === 'launchedStrike') ui.showToast('已从航母紧急弹射战机执行打击');
}

function handleAction(action) {
  switch (action) {
    case 'strike': {
      let tx, tz;
      if (selectedEnemyKey) {
        const info = world.getTargetInfo(selectedEnemyKey);
        if (info && info.alive) { tx = info.x; tz = info.z; }
      }
      const r = world.callAirstrike(tx, tz, state.strikeSize);
      ui.showToast(`已呼叫 ${state.strikeSize} 架舰载机从多航母弹射起飞！目标 (${r.targetX.toFixed(0)}, ${r.targetZ.toFixed(0)})`);
      break;
    }
    case 'armStrike': state.armMode = state.armMode === 'strike' ? null : 'strike'; updateArmBanner(); break;
    case 'armMove': {
      if (!selectedTankIds.some((id) => world.tanks.some((t) => t.id === id && t.alive))) {
        selectedTankIds = world.tanks.filter((t) => t.alive && t.team === 'blue').map((t) => t.id);
      }
      state.armMode = state.armMode === 'move' ? null : 'move';
      updateArmBanner();
      break;
    }
    case 'armFleetMove': state.armMode = state.armMode === 'fleetMove' ? null : 'fleetMove'; updateArmBanner(); break;
    case 'cancelArm': state.armMode = null; updateArmBanner(); break;
    case 'selectAllBlue':
      selectedTankIds = world.tanks.filter((t) => t.alive && t.team === 'blue').map((t) => t.id);
      selectedEnemyKey = null;
      ui.showToast(`已选中全部 ${selectedTankIds.length} 辆蓝军坦克（右键陆地机动或点「地面机动令」）`);
      break;
    case 'reinforceBlue': {
      const added = world.spawnReinforcements('blue', 2);
      ui.showToast(added.length ? `蓝军增援 ${added.length} 辆主战坦克已抵达后方基地` : '蓝军坦克数量已达上限');
      break;
    }
    case 'fleetPatrol': world.resumeFleetPatrol(); ui.showToast('航母编队恢复近海巡航'); break;
    case 'fireCannon':
      if (!world.playerTankId) enterTankMode();
      world.tankFireOnce = true;
      break;
    case 'nextTank': {
      if (state.cameraMode !== 'tank') setCameraMode('tank');
      const nxt = world.selectNextBlueTank(world.playerTankId);
      if (nxt) {
        world.enterTankControl(nxt.id);
        selectedTankIds = [nxt.id];
        state.tankCamYawOffset = 0;
        snapCameraToTank();
        ui.showToast(`切换座驾：${nxt.code}（耐久 ${Math.round(nxt.hp)}%）`);
      } else ui.showToast('当前无存活蓝军坦克可接管，请点击「增援 2 辆坦克」');
      break;
    }
    case 'gunnerView':
      state.gunnerView = !state.gunnerView;
      $('btnGunner').classList.toggle('active', state.gunnerView);
      break;
    case 'takeJet': {
      const flying = world.jets.filter((j) => j.state !== 'deckRoll' && j.state !== 'landed');
      const cur = getPlayerJet();
      if (cur) {
        setCameraMode('jet', { jetId: cur.id });
        ui.showToast(`正在驾驶海隼-31（机号 ${cur.code}）`);
      } else if (flying.length) {
        setCameraMode('jet', { jetId: flying[0].id });
        ui.showToast(`已接管在空/弹射战机：机号 ${flying[0].code}`);
      } else {
        setCameraMode('jet', { pendingPlayer: true, launchNewPlayer: true });
        ui.showToast('当前无在空战机，已从旗舰紧急弹射一架并由你接管');
      }
      break;
    }
    case 'launchPlayerJet':
      setCameraMode('jet', { pendingPlayer: true, launchNewPlayer: true });
      ui.showToast(`旗舰 CV-${state.flagshipId.slice(3)} 紧急弹射战机，离舰后由你驾驶`);
      break;
    case 'returnJet': {
      const pj = getPlayerJet();
      const n = world.returnJetHome(pj ? pj.id : null);
      if (n > 0) {
        const cid = pj ? pj.carrierId : state.flagshipId;
        ui.showToast('舰载机转入自动返航着舰航线，镜头切至航母甲板观看着舰');
        setCameraMode('fleet', { carrierId: cid });
      } else ui.showToast('当前没有处于飞行/返航状态的接管战机');
      break;
    }
    case 'gear': {
      const pj = getPlayerJet();
      if (pj) {
        pj.gearTarget = pj.gear > 0.5 ? 0 : 1;
        $('btnGear').classList.toggle('active', pj.gearTarget > 0.5);
      } else ui.showToast('请先接管一架舰载机');
      break;
    }
    case 'fireMissile': firePlayerMissileNow(); break;
    case 'sound': {
      const on = audio.toggle();
      $('btnSound').textContent = on ? '音效 开' : '音效 关';
      $('btnSound').classList.toggle('on', on);
      ui.showToast(on ? '战场音效已开启（火炮、爆炸、导弹与弹射蒸汽）' : '音效已静音');
      break;
    }
    case 'photo': {
      renderer.render(scene, camera);
      const url = canvas.toDataURL('image/png');
      state._lastPhotoBytes = url.length;
      const a = document.createElement('a');
      a.href = url;
      a.download = `littoral-lab-${state.cameraMode}-${env.state.lightEnv}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      ui.showToast('已导出当前视角 PNG 截图');
      break;
    }
    case 'clean':
      state.cleanView = !state.cleanView;
      document.body.classList.toggle('clean-view', state.cleanView);
      $('cleanExit').classList.toggle('hidden', !state.cleanView);
      break;
    case 'panel':
      state.panelOpen = !state.panelOpen;
      document.body.classList.toggle('panel-open', state.panelOpen);
      break;
    case 'mobileCam': {
      const order = ['command', 'tank', 'jet', 'fleet', 'free'];
      const next = order[(order.indexOf(state.cameraMode) + 1) % order.length];
      setCameraMode(next);
      break;
    }
    case 'tbPrimary':
      if (state.cameraMode === 'command' || state.cameraMode === 'free') handleAction('strike');
      else if (state.cameraMode === 'tank') handleAction('fireCannon');
      else if (state.cameraMode === 'jet') handleAction('fireMissile');
      else handleAction('strike');
      break;
    case 'tbSecondary':
      if (state.cameraMode === 'command') handleAction('selectAllBlue');
      else if (state.cameraMode === 'tank') handleAction('nextTank');
      else if (state.cameraMode === 'jet') handleAction('returnJet');
      else if (state.cameraMode === 'free') {
        setCameraMode('command');
        applyHeroCamera();
        ui.showToast('已返回战略指挥全景视角');
      } else {
        const idx = world.carriers.findIndex((c) => c.id === state.flagshipId);
        state.flagshipId = world.carriers[(idx + 1) % world.carriers.length].id;
        setCameraMode('fleet', { carrierId: state.flagshipId });
      }
      break;
    case 'waveWire':
      state.waveWire = !state.waveWire;
      waterMat.wireframe = state.waveWire;
      $('btnWaveWire').classList.toggle('active', state.waveWire);
      break;
    case 'landWire':
      state.landWire = !state.landWire;
      terrainWorld.landMat.wireframe = state.landWire;
      $('btnLandWire').classList.toggle('active', state.landWire);
      break;
    case 'reset':
      resetBattle();
      ui.showToast('战场已重置：蓝军 16 辆、红军 20 辆坦克与 3 航母编队重新部署');
      break;
    default: break;
  }
}

function resetBattle() {
  clearTankVisuals();
  clearJetVisuals();
  fx.reset();
  world.reset();
  ui.clearLog();
  for (const s of world.structures) terrainWorld.resetStructureVisuals([s]);
  selectedTankIds = [];
  selectedEnemyKey = null;
  state.armMode = null;
  updateArmBanner();
  setCameraMode('command');
  applyHeroCamera();
}

function applyHeroCamera() {
  // Frame both land tank battlefields (left/west) and 3-carrier strike group at sea (right/east)
  camera.fov = (window.innerWidth / window.innerHeight) < 0.85 ? 62 : 43;
  camera.updateProjectionMatrix();
  controls.target.set(195, 10, 40);
  if (window.innerWidth / window.innerHeight < 0.85) {
    camera.position.set(1418, 2489, 2393);
  } else {
    camera.position.set(856, 1350, 1312);
  }
  camera.up.set(0, 1, 0);
  controls.update();
}

// Event delegation for all buttons & segmented selectors
document.addEventListener('click', (e) => {
  const t = e.target && e.target.closest ? e.target.closest('button') : null;
  if (!t) return;
  if (t.dataset.cam) {
    const m = t.dataset.cam;
    if (m === 'tank') enterTankMode();
    else if (m === 'jet') {
      // Prefer currently flying jet or launch player jet cleanly
      const flying = world.jets.find((j) => j.y > 25 || j.state === 'catPre' || j.state === 'catRun');
      if (flying) setCameraMode('jet', { jetId: flying.id });
      else {
        setCameraMode('jet', { pendingPlayer: true, launchNewPlayer: true });
        ui.showToast('旗舰弹射舰载机中，离舰后由你手动驾驶');
      }
    } else setCameraMode(m);
    return;
  }
  if (t.dataset.action) { handleAction(t.dataset.action); return; }
  if (t.dataset.strikeSize) {
    state.strikeSize = Number(t.dataset.strikeSize);
    document.querySelectorAll('[data-strike-size]').forEach((b) => b.classList.toggle('active', b === t));
    return;
  }
  if (t.dataset.flagship) {
    state.flagshipId = t.dataset.flagship;
    updateFlagshipUI();
    if (state.cameraMode === 'fleet') setCameraMode('fleet', { carrierId: state.flagshipId });
    return;
  }
  if (t.dataset.preset) {
    env.applySeaPreset(t.dataset.preset);
    ui.showToast(`已载入海况预设：${t.textContent}`);
    return;
  }
  if (t.dataset.light) {
    env.applyLightPreset(t.dataset.light);
    return;
  }
  if (t.dataset.water) {
    env.applyWaterStyle(t.dataset.water);
    return;
  }
});

// Checkboxes & sliders
$('toggleAI').addEventListener('change', (e) => { world.params.aiBattle = e.target.checked; });
$('toggleBlueAA').addEventListener('change', (e) => { world.params.blueAirDefense = e.target.checked; });
$('toggleRedRaids').addEventListener('change', (e) => { world.params.redRaids = e.target.checked; });
$('toggleReinforce').addEventListener('change', (e) => { world.params.autoReinforce = e.target.checked; });
$('toggleAutoReturn').addEventListener('change', (e) => { world.params.autoReturnJets = e.target.checked; });
$('toggleHp').addEventListener('change', (e) => { state.showHp = e.target.checked; });
$('toggleAutoAim').addEventListener('change', (e) => { world.tankAutoAim = e.target.checked; });
$('sliderThrottle').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  $('outThrottle').textContent = `${v}%`;
  const j = getPlayerJet();
  if (j) j.playerThrottle = v / 100;
});
$('sliderFleetKn').addEventListener('input', (e) => {
  const v = Number(e.target.value);
  $('outFleetKn').textContent = `${v.toFixed(1).replace(/\.0$/, '')} kn`;
  world.params.fleetSpeedKn = v;
});

// Mobile range intent lock: horizontal slide changes value, vertical slide scrolls panel, no jump on touch down
for (const input of document.querySelectorAll('input[type="range"]')) {
  let sx = 0, sy = 0, sv = 0, lock = null, lastY = 0;
  input.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    const t = e.touches[0];
    sx = t.clientX; sy = t.clientY; lastY = t.clientY; sv = Number(input.value); lock = 'pending';
    e.preventDefault();
  }, { passive: false });
  input.addEventListener('touchmove', (e) => {
    if (!lock || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy;
    if (lock === 'pending' && Math.hypot(dx, dy) > 7) lock = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    if (lock === 'x') {
      const min = Number(input.min || 0), max = Number(input.max || 100), step = Number(input.step || 1) || 1;
      const span = Math.max(120, input.getBoundingClientRect().width);
      const raw = sv + (dx / span) * (max - min);
      const val = Math.round(raw / step) * step;
      input.value = String(Math.max(min, Math.min(max, val)));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (lock === 'y') {
      const panel = input.closest('.panel');
      if (panel) panel.scrollTop += (lastY - t.clientY);
      lastY = t.clientY;
    }
    e.preventDefault();
  }, { passive: false });
  input.addEventListener('touchend', () => { lock = null; });
  input.addEventListener('touchcancel', () => { lock = null; });
}

// Minimap
const minimap = createMinimapController($('minimap'), {
  onPick: ({ x, z, button }) => {
    if (button === 2) {
      if (terrainHeight(x, z) > 1.2) {
        if (!selectedTankIds.length) selectedTankIds = world.tanks.filter((t) => t.alive && t.team === 'blue').map((t) => t.id);
        world.orderMoveTanks(selectedTankIds, x, z);
      } else world.orderFleetMove(x, z);
      return;
    }
    if (state.armMode) {
      state.armMode = null;
      updateArmBanner();
      if (terrainHeight(x, z) > 1.2) world.orderMoveTanks(selectedTankIds, x, z);
      else world.orderFleetMove(x, z);
      return;
    }
    if (state.cameraMode !== 'command') setCameraMode('command');
    const y = Math.max(0, terrainHeight(x, z));
    const dx = x - controls.target.x, dz = z - controls.target.z;
    controls.target.x = x; controls.target.z = z; controls.target.y = y;
    camera.position.x += dx; camera.position.z += dz;
  }
});
if (!isSmallScreen) document.body.classList.remove('panel-open');
else state.panelOpen = false;

// On narrow mobile screens merge scoreboard & minimap into the single left drawer so drawers never overlap
if (isSmallScreen) {
  const sec = document.createElement('section');
  sec.className = 'sec';
  sec.innerHTML = '<h2>战场态势与战术雷达</h2>';
  const sg = document.querySelector('#rightPanel .score-grid');
  const fs = $('fleetStatus');
  const as = $('airDefStatus');
  const mm = $('minimap');
  if (sg) sec.appendChild(sg);
  if (fs) sec.appendChild(fs);
  if (as) sec.appendChild(as);
  if (mm) sec.appendChild(mm);
  $('leftPanel').appendChild(sec);
}

// Canvas mouse / touch / pointer interaction
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

canvas.addEventListener('pointerdown', (e) => {
  lastPointerPos = { x: e.clientX, y: e.clientY };
  if (!e.isPrimary && e.pointerType === 'touch') {
    if (pointerInfo) pointerInfo.moved = true;
    return;
  }
  pointerInfo = { x: e.clientX, y: e.clientY, button: e.button, time: performance.now(), moved: false, id: e.pointerId };
});

canvas.addEventListener('pointermove', (e) => {
  if (pointerInfo && e.pointerId === pointerInfo.id) {
    if (Math.hypot(e.clientX - pointerInfo.x, e.clientY - pointerInfo.y) > (state.cameraMode === 'free' ? 4 : 7)) pointerInfo.moved = true;
    if (state.cameraMode === 'tank' && (e.buttons === 2 || pointerInfo.button === 2) && pointerInfo.moved) {
      const dx = e.clientX - lastPointerPos.x, dy = e.clientY - lastPointerPos.y;
      state.tankCamYawOffset -= dx * 0.0055;
      state.tankCamPitchOffset = Math.max(-0.1, Math.min(1.2, state.tankCamPitchOffset + dy * 0.004));
    } else if (state.cameraMode === 'free' && state.freeCam && pointerInfo.moved) {
      const dx = e.clientX - lastPointerPos.x, dy = e.clientY - lastPointerPos.y;
      state.freeCam.yaw -= dx * 0.0042;
      state.freeCam.pitch = Math.max(-1.48, Math.min(1.48, state.freeCam.pitch - dy * 0.0042));
      // Rotate immediately so mouse look has zero frame lag
      camera.rotation.set(state.freeCam.pitch, state.freeCam.yaw, 0, 'YXZ');
    }
  }
  lastPointerPos = { x: e.clientX, y: e.clientY };

  if (state.cameraMode === 'tank' && e.pointerType !== 'touch') {
    const gp = raycastScreenGround(e.clientX, e.clientY);
    if (gp) {
      world.tankInput.aimPoint = { x: gp.x, y: gp.y, z: gp.z };
      world.tankInput.turretWorldHeading = null;
    }
  }
  if ((state.cameraMode === 'command' || state.cameraMode === 'free') && e.pointerType === 'mouse' && !pointerInfo) {
    const now = performance.now();
    if (now - (state._hoverCheckAt || 0) > 70) {
      state._hoverCheckAt = now;
      state.hoveredUnit = pickUnitAtScreen(e.clientX, e.clientY);
      canvas.style.cursor = state.armMode || state.hoveredUnit ? 'pointer' : (state.cameraMode === 'free' ? 'grab' : 'default');
    }
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (!pointerInfo || e.pointerId !== pointerInfo.id) { if (e.isPrimary !== false) pointerInfo = null; return; }
  const info = pointerInfo;
  pointerInfo = null;
  if (info.moved || performance.now() - info.time > 900) return;
  if (info.button === 2) { handleRightTap(e.clientX, e.clientY); return; }
  if (info.button === 0) {
    if (state.cameraMode === 'command' || state.cameraMode === 'free') handleCommandLeftTap(e.clientX, e.clientY, e.shiftKey);
    else if (state.cameraMode === 'tank') {
      const gp = raycastScreenGround(e.clientX, e.clientY);
      if (gp) world.tankInput.aimPoint = { x: gp.x, y: gp.y, z: gp.z };
      world.tankFireOnce = true;
    }
  }
});
canvas.addEventListener('pointercancel', (e) => { if (pointerInfo && e.pointerId === pointerInfo.id) pointerInfo = null; });
canvas.addEventListener('wheel', (e) => {
  if (state.cameraMode !== 'free') return;
  e.preventDefault();
  const dir = camera.getWorldDirection(new THREE.Vector3());
  const step = -Math.sign(e.deltaY) * Math.min(240, Math.max(6, Math.abs(e.deltaY) * 0.6));
  camera.position.addScaledVector(dir, step);
  const floorY = Math.max(terrainHeight(camera.position.x, camera.position.z), 0) + 2.5;
  if (camera.position.y < floorY) camera.position.y = floorY;
}, { passive: false });

window.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
  keys.add(e.code);
  if (e.code === 'Tab') {
    e.preventDefault();
    if (e.repeat) return;
    if (state.cameraMode === 'jet') {
      const flying = world.jets.filter((j) => j.y > 20 || j.state === 'catPre' || j.state === 'catRun');
      if (flying.length) {
        const idx = flying.findIndex((j) => j.id === world.playerJetId);
        const next = flying[(idx + 1) % flying.length];
        setCameraMode('jet', { jetId: next.id });
      }
    } else if (state.cameraMode === 'tank') handleAction('nextTank');
    else {
      const nxt = world.selectNextBlueTank(selectedTankIds[0] || null);
      if (nxt) selectedTankIds = [nxt.id];
    }
  } else if (e.code === 'KeyB' && !e.repeat) handleAction('strike');
  else if (e.code === 'KeyM' && !e.repeat) handleAction('armMove');
  else if (e.code === 'KeyF' && !e.repeat) {
    if (state.cameraMode === 'free') setCameraMode(state.prevNonFreeMode || 'command');
    else { state.prevNonFreeMode = state.cameraMode; setCameraMode('free'); }
  }
  else if (e.code === 'KeyH' && !e.repeat) handleAction('clean');
  else if (e.code === 'KeyG' && !e.repeat && state.cameraMode === 'jet') handleAction('gear');
  else if (e.code === 'Escape') {
    if (state.cleanView) handleAction('clean');
    if (state.armMode) { state.armMode = null; updateArmBanner(); }
    if (document.body.classList.contains('panel-open') && isSmallScreen) { document.body.classList.remove('panel-open'); state.panelOpen = false; }
  } else if (e.code === 'Space' && (state.cameraMode === 'jet' || state.cameraMode === 'free')) {
    e.preventDefault();
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => { keys.clear(); virtualKeys.clear(); });

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.fov = camera.aspect < 0.85 ? 62 : 43;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight, false);
});
camera.fov = (window.innerWidth / window.innerHeight) < 0.85 ? 62 : 43;
camera.updateProjectionMatrix();
renderer.setSize(window.innerWidth, window.innerHeight, false);

// Simulation + visual step
function stepSimulation(dt) {
  const simDt = Math.min(0.1, Math.max(0.001, dt));
  // Populate player input before physics step
  if (state.cameraMode === 'tank' && world.playerTankId) {
    const wIn = (hasKey('KeyW') || hasKey('ArrowUp') ? 1 : 0) - (hasKey('KeyS') || hasKey('ArrowDown') ? 1 : 0);
    const sIn = (hasKey('KeyA') || hasKey('ArrowLeft') ? 1 : 0) - (hasKey('KeyD') || hasKey('ArrowRight') ? 1 : 0);
    world.tankInput.throttle = wIn;
    world.tankInput.steer = sIn;
    world.tankInput.firing = hasKey('Space');
    // Note: gunner camera looks along barrel for sighting; do NOT feed camera ray back into aimPoint (prevents closed-loop pitch oscillation)
  }

  if (state.cameraMode === 'jet') {
    const j = getPlayerJet();
    if (j) {
      world.jetInput.pitch = (hasKey('KeyW') || hasKey('ArrowUp') ? 1 : 0) - (hasKey('KeyS') || hasKey('ArrowDown') ? 1 : 0);
      world.jetInput.turn = (hasKey('KeyA') || hasKey('ArrowLeft') ? 1 : 0) - (hasKey('KeyD') || hasKey('ArrowRight') ? 1 : 0);
      if (hasKey('ShiftLeft') || hasKey('ShiftRight')) j.playerThrottle = Math.min(1, (j.playerThrottle ?? 0.58) + simDt * 0.45);
      if (hasKey('ControlLeft') || hasKey('ControlRight')) j.playerThrottle = Math.max(0, (j.playerThrottle ?? 0.58) - simDt * 0.45);
      state.jetFireTimer = Math.max(0, state.jetFireTimer - simDt);
      if (hasKey('Space') && state.jetFireTimer <= 0 && j.state === 'player') {
        state.jetFireTimer = 0.36;
        firePlayerMissileNow();
      }
    }
  }

  world.step(simDt, { time: env.state.waveTime, waves: env.getSpectrum().waves });

  // Drain FX & trigger visuals + audio
  const events = world.drainFx();
  for (const ev of events) {
    fx.handleEvent(ev);
    if (ev.type === 'muzzle') audio.cannon(Math.hypot(ev.x - camera.position.x, ev.z - camera.position.z));
    else if (ev.type === 'tankDestroyed' || ev.type === 'structureDown' || ev.type === 'bombBoom') audio.explosion(ev.power || 1.5, Math.hypot(ev.x - camera.position.x, ev.z - camera.position.z));
    else if (ev.type === 'shellBoom' || ev.type === 'missileBoom' || ev.type === 'explosion') audio.explosion(ev.power || 1, Math.hypot(ev.x - camera.position.x, ev.z - camera.position.z));
    else if (ev.type === 'waterPlume') audio.splash(Math.hypot(ev.x - camera.position.x, ev.z - camera.position.z));
    else if (ev.type === 'weaponRelease' && ev.kind === 'missile') audio.missile(Math.hypot(ev.x - camera.position.x, ev.z - camera.position.z));
    else if (ev.type === 'liftoff') audio.catapult(Math.hypot(ev.x - camera.position.x, ev.z - camera.position.z));
  }

  // Bow spray for moving carriers
  state.bowSprayTimer += simDt;
  if (state.bowSprayTimer > 0.22) {
    state.bowSprayTimer = 0;
    for (const c of world.carriers) {
      if (c.speedKn < 6) continue;
      const b1 = shipLocalToWorld(c, 13, 0.5, 150);
      const b2 = shipLocalToWorld(c, -13, 0.5, 150);
      env.spray.burst(b1.x, b1.y, b1.z, 2, 0.45);
      env.spray.burst(b2.x, b2.y, b2.z, 2, 0.45);
    }
  }

  // Sync visual scene graph
  syncTankVisuals();
  syncCarrierVisuals(simDt);
  syncJetVisuals(simDt);
  terrainWorld.syncStructures(world.structures, simDt, world.time);

  // Camera follow before FX update (so distance-based FX & shadows use current camera)
  updateCamera(simDt);
  const focusX = state.cameraMode === 'command' || state.cameraMode === 'fleet' ? controls.target.x : camera.position.x;
  const focusZ = state.cameraMode === 'command' || state.cameraMode === 'fleet' ? controls.target.z : camera.position.z;
  env.updateEnvironment(simDt, focusX, focusZ);

  fx.update(simDt, world, camera, selectedTankIds, selectedEnemyKey);
  wakes.update(simDt, env.state.waveTime, env.getSpectrum().waves, waterMat.uniforms.uAmbientColor.value, true);
  audio.update(simDt, env.state.windSpeed, env.state.waveScale, env.state.rain);
}

function renderFrame() {
  env.skyMesh.position.copy(camera.position);
  env.waterUniforms.uCamPos.value.copy(camera.position);
  const t0 = performance.now();
  renderer.render(scene, camera);
  const ms = performance.now() - t0;
  state.renderMsAvg = state.renderMsAvg * 0.9 + ms * 0.1;
  ui.updateUI({
    world, camera, cameraMode: state.cameraMode,
    selectedTankIds, selectedEnemyKey, showHp: state.showHp,
    hoveredUnit: state.hoveredUnit, strikeSize: state.strikeSize,
    cleanView: state.cleanView, renderStats: null
  });
  minimap.draw(world, camera, controls.target, selectedTankIds, world.playerTankId, selectedEnemyKey);
}

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min(0.1, Math.max(0.001, (now - state.lastFrameMs) / 1000));
  state.lastFrameMs = now;
  state.fps = state.fps * 0.95 + (1 / Math.max(1e-3, dt)) * 0.05;
  if (state.manualMode) return;
  stepSimulation(dt);
  renderFrame();
}

// Initial visual sync & hero camera
applyHeroCamera();
syncTankVisuals();
syncCarrierVisuals(0);
fx.update(0.016, world, camera, [], null);
wakes.update(0.016, env.state.waveTime, env.getSpectrum().waves, waterMat.uniforms.uAmbientColor.value, true);
renderFrame();
requestAnimationFrame(animate);

// Debug / QA hook
window.__LITTORAL_LAB__ = {
  ready: true,
  world,
  setManualMode(v) { state.manualMode = Boolean(v); state.lastFrameMs = performance.now(); },
  step(dt = 1 / 60, steps = 1) {
    for (let i = 0; i < steps; i++) stepSimulation(dt);
    renderFrame();
  },
  renderOnce() { renderFrame(); },
  getState() {
    const counts = world.aliveCounts();
    let minSpacing = Infinity;
    for (let i = 0; i < world.carriers.length; i++) for (let j = i + 1; j < world.carriers.length; j++) {
      minSpacing = Math.min(minSpacing, Math.hypot(world.carriers[i].x - world.carriers[j].x, world.carriers[i].z - world.carriers[j].z));
    }
    const pj = getPlayerJet();
    return {
      cameraMode: state.cameraMode,
      manualMode: state.manualMode,
      freeYaw: state.freeCam ? state.freeCam.yaw : null,
      freePitch: state.freeCam ? state.freeCam.pitch : null,
      blueAlive: counts.blue,
      redAlive: counts.red,
      blueLost: world.stats.blueLost,
      redLost: world.stats.redLost,
      airKills: world.stats.airKills,
      sorties: world.stats.sorties,
      samLaunched: world.stats.samLaunched || 0,
      samHits: world.stats.samHits || 0,
      airstrikesCalled: world.stats.airstrikesCalled,
      activeJets: world.jets.filter((j) => (j.team || 'blue') === 'blue').length,
      totalJetsInWorld: world.jets.length,
      redRaidersActive: world.jets.filter((j) => j.team === 'red' && j.hp > 0).length,
      redRaidersShotDown: world.stats.redRaidersShotDown || 0,
      blueSamLaunched: world.stats.blueSamLaunched || 0,
      interceptedProjectiles: world.stats.interceptedProjectiles || 0,
      friendlyFireJetDamage: world.stats.friendlyFireJetDamage || 0,
      jetsRecovered: world.stats.jetsRecovered,
      landings: world.stats.landings,
      jetsLost: world.stats.jetsLost,
      carrierCount: world.carriers.length,
      carriers: world.carriers.map((c) => ({ id: c.id, x: c.x, y: c.heave, z: c.z, heading: c.heading, speedKn: c.speedKn, launches: c.launches, roll: c.roll, pitch: c.pitch })),
      fleetMode: world.fleet.mode,
      minPairSpacing: minSpacing,
      playerTankId: world.playerTankId,
      playerJetId: world.playerJetId,
      playerJetState: pj ? pj.state : null,
      playerJetCarrierId: pj ? pj.carrierId : null,
      playerTankCount: world.tanks.filter((t) => t.alive && t.mode === 'player').length,
      selectedTankIds: [...selectedTankIds],
      selectedEnemyKey,
      armMode: state.armMode,
      strikeSize: state.strikeSize,
      cleanView: state.cleanView,
      soundOn: audio.enabled,
      gunnerView: state.gunnerView,
      lightEnv: env.state.lightEnv,
      seaPreset: env.state.seaPreset,
      waterStyle: env.state.waterStyle,
      waveWire: state.waveWire,
      landWire: state.landWire,
      flagshipId: state.flagshipId,
      renderCalls: renderer.info.render.calls,
      renderTriangles: renderer.info.render.triangles,
      renderMsAvg: state.renderMsAvg,
      photoBytes: state._lastPhotoBytes || 0,
      logsTail: world.logs.slice(-6).map((l) => l.text)
    };
  },
  setCameraMode(mode, opts) { return setCameraMode(mode, opts); },
  enterTankMode(id) { enterTankMode(id); },
  selectTank(id) { selectedTankIds = [id]; },
  selectTanks(ids) { selectedTankIds = [...ids]; },
  selectEnemyKey(key) { selectedEnemyKey = key; },
  callAirstrike(x, z, count = state.strikeSize) { return world.callAirstrike(x, z, count); },
  orderMove(ids, x, z) { return world.orderMoveTanks(ids, x, z); },
  orderFleetMove(x, z) { return world.orderFleetMove(x, z); },
  resumeFleetPatrol() { world.resumeFleetPatrol(); },
  fireMissileAt(x, z) { return world.fireAirMissile(x, z, {}); },
  firePlayerTankAt(x, y, z) { return world.firePlayerTankAt(x, y, z); },
  handleAction,
  setAIBattle(on) { world.params.aiBattle = Boolean(on); $('toggleAI').checked = Boolean(on); },
  setBlueAirDefense(on) { world.params.blueAirDefense = Boolean(on); $('toggleBlueAA').checked = Boolean(on); },
  setRedRaids(on) { world.params.redRaids = Boolean(on); $('toggleRedRaids').checked = Boolean(on); },
  setAutoReinforce(on) { world.params.autoReinforce = Boolean(on); $('toggleReinforce').checked = Boolean(on); },
  setAutoReturnJets(on) { world.params.autoReturnJets = Boolean(on); $('toggleAutoReturn').checked = Boolean(on); },
  applyPreset(id) { env.applySeaPreset(id); },
  applyLight(id) { env.applyLightPreset(id); },
  applyWaterStyle(id) { env.applyWaterStyle(id); },
  resetBattle() { resetBattle(); },
  applyHeroCamera() { applyHeroCamera(); },
  projectWorld(x, y, z) {
    const v = new THREE.Vector3(x, y, z).project(camera);
    return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight, ndcZ: v.z, visible: v.z >= -1 && v.z <= 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 };
  },
  cameraPosition() { return { x: camera.position.x, y: camera.position.y, z: camera.position.z, targetX: controls.target.x, targetY: controls.target.y, targetZ: controls.target.z }; },
  raycastGroundAt(sx, sy) { return raycastScreenGround(sx, sy); },
  pickUnitAtScreen(sx, sy) { return pickUnitAtScreen(sx, sy); },
  findUnitScreenPoint(kind, id) {
    let obj = null;
    if (kind === 'tank') obj = world.tanks.find((t) => t.id === id);
    else if (kind === 'carrier') obj = world.carriers.find((c) => c.id === id);
    else obj = world.structures.find((s) => s.id === id);
    if (!obj) return null;
    const y = kind === 'tank' ? obj.y + 1.8 : kind === 'carrier' ? obj.heave + 20 : obj.y + obj.h * 0.5;
    return this.projectWorld(obj.x, y, obj.z);
  },
  setCameraPose(pos, target) {
    camera.position.set(pos.x, pos.y, pos.z);
    controls.target.set(target.x, target.y, target.z);
    camera.up.set(0, 1, 0);
    camera.lookAt(controls.target);
    controls.update();
  },
  isTankLand(x, z) { return isTankLand(x, z); }
};
