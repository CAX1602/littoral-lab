import { terrainHeight, isNavigableWater } from './terrain-math.js';
import { fastWaterHeightAt } from './waves-math.js';
import {
  clamp, wrapAngle, shipLocalToWorld, worldToShipLocal,
  LANDING, CATAPULTS, DECK_Y, WHEEL_CLEARANCE, TAN_GS, DEG, headingFromTo
} from './battle-math.js';

export const FLEET_PATROL = { cx: 1020, cz: 200, a: 330, b: 520, th0: 3.68 };
export const FLEET_SLOTS = [
  { lx: 0, lz: 0 },
  { lx: -210, lz: -430 },
  { lx: 210, lz: -430 }
];

const CARRIER_SPECS = [
  { id: 'CV-19', hullNumber: '19', name: '沧岳' },
  { id: 'CV-21', hullNumber: '21', name: '远岳' },
  { id: 'CV-23', hullNumber: '23', name: '镇岳' }
];

function patrolGuideAt(theta) {
  const { cx, cz, a, b } = FLEET_PATROL;
  const gx = cx + a * Math.cos(theta), gz = cz + b * Math.sin(theta);
  const tx = -a * Math.sin(theta), tz = b * Math.cos(theta);
  const h = Math.atan2(tx, tz);
  const dsDth = Math.hypot(a * Math.sin(theta), b * Math.cos(theta));
  return { gx, gz, h, dsDth };
}

export function createInitialCarriers() {
  const g = patrolGuideAt(FLEET_PATROL.th0);
  const knots = 14 * 0.5144;
  return CARRIER_SPECS.map((spec, i) => {
    const slot = FLEET_SLOTS[i];
    const sx = g.gx + slot.lx * Math.cos(g.h) + slot.lz * Math.sin(g.h);
    const sz = g.gz - slot.lx * Math.sin(g.h) + slot.lz * Math.cos(g.h);
    return {
      ...spec,
      index: i,
      x: sx, z: sz,
      heading: g.h,
      speedKn: 14,
      speedMs: knots,
      prevX: sx, prevZ: sz,
      vx: Math.sin(g.h) * knots, vz: Math.cos(g.h) * knots,
      heave: 0, heaveVel: 0, pitch: 0, pitchVel: 0, roll: 0, rollVel: 0,
      slotLX: slot.lx, slotLZ: slot.lz,
      jbd: [0, 0],
      jbdHold: [0, 0],
      nextLaunchAt: 0,
      launches: 0,
      recoveries: 0
    };
  });
}

export function createInitialFleet() {
  const g = patrolGuideAt(FLEET_PATROL.th0);
  return {
    mode: 'patrol', // 'patrol' | 'move' | 'anchor' | 'rejoin'
    theta: FLEET_PATROL.th0,
    x: g.gx, z: g.gz, heading: g.h, speedMs: 14 * 0.5144,
    targetX: g.gx, targetZ: g.gz,
    linearSpeedMs: 14 * 0.5144
  };
}

function isWaterSafe(x, z) {
  if (!isNavigableWater(x, z)) return false;
  // Keep full hull clear of shallow water by checking bow/stern points later via carrier steering lookahead
  return true;
}

// Velocity-matching formation controller: steer toward desired velocity vector (slot velocity feedforward + position error feedback)
function steerCarrierFormation(carrier, slotX, slotZ, slotVx, slotVz, dt, maxSpeedMs, turnRateMax = 0.055) {
  const ex = slotX - carrier.x, ez = slotZ - carrier.z;
  const kPos = 0.22;
  let vxDes = slotVx + kPos * ex;
  let vzDes = slotVz + kPos * ez;
  const vMag = Math.hypot(vxDes, vzDes);
  if (vMag > maxSpeedMs && vMag > 1e-4) {
    vxDes = (vxDes / vMag) * maxSpeedMs;
    vzDes = (vzDes / vMag) * maxSpeedMs;
  }
  let desH = vMag > 0.25 ? Math.atan2(vxDes, vzDes) : carrier.heading;
  let desSpeed = vMag;

  // Water-depth lookahead: if desired course enters shallow water within 180m, pick nearest clear heading
  const probeH = (hh) => {
    const px = carrier.x + Math.sin(hh) * 110, pz = carrier.z + Math.cos(hh) * 110;
    const px2 = carrier.x + Math.sin(hh) * 220, pz2 = carrier.z + Math.cos(hh) * 220;
    return isWaterSafe(px, pz) && isWaterSafe(px2, pz2);
  };
  if (!probeH(desH)) {
    let found = false;
    for (const off of [0.18, -0.18, 0.36, -0.36, 0.6, -0.6, 0.95, -0.95, 1.35, -1.35, 1.9, -1.9, 2.5, -2.5]) {
      const hh = wrapAngle(desH + off);
      if (probeH(hh)) { desH = hh; found = true; break; }
    }
    if (!found) { desH = wrapAngle(carrier.heading + 1.2); desSpeed = Math.min(desSpeed, 3); }
  }

  const turnStep = clamp(wrapAngle(desH - carrier.heading), -turnRateMax * dt, turnRateMax * dt);
  carrier.heading = wrapAngle(carrier.heading + turnStep);

  carrier.speedMs += clamp(desSpeed - carrier.speedMs, -2.4 * dt, 1.9 * dt);
  if (carrier.speedMs < 0) carrier.speedMs = 0;

  const nx = carrier.x + Math.sin(carrier.heading) * carrier.speedMs * dt;
  const nz = carrier.z + Math.cos(carrier.heading) * carrier.speedMs * dt;
  if (isWaterSafe(nx, nz)) {
    carrier.x = nx;
    carrier.z = nz;
  } else {
    carrier.speedMs *= 0.5;
  }
  carrier.speedKn = carrier.speedMs / 0.5144;
}

export function stepCarriers(world, dt, env = {}) {
  const fleet = world.fleet;
  const waves = env.waves || world.waves || [];
  const waveTime = world.waveTime;
  const cruiseSpeed = (world.params.fleetSpeedKn ?? 14) * 0.5144;

  if (fleet.mode === 'patrol') {
    fleet.linearSpeedMs += (cruiseSpeed - fleet.linearSpeedMs) * Math.min(1, dt * 0.5);
    const g = patrolGuideAt(fleet.theta);
    fleet.theta += (fleet.linearSpeedMs * dt) / Math.max(50, g.dsDth);
    if (fleet.theta > Math.PI * 4) fleet.theta -= Math.PI * 2;
    const g2 = patrolGuideAt(fleet.theta);
    fleet.x = g2.gx; fleet.z = g2.gz; fleet.heading = g2.h;
  } else if (fleet.mode === 'move' || fleet.mode === 'rejoin') {
    const goalX = fleet.mode === 'rejoin' ? patrolGuideAt(fleet.theta).gx : fleet.targetX;
    const goalZ = fleet.mode === 'rejoin' ? patrolGuideAt(fleet.theta).gz : fleet.targetZ;
    const dx = goalX - fleet.x, dz = goalZ - fleet.z;
    const dist = Math.hypot(dx, dz);
    const desH = dist > 2 ? Math.atan2(dx, dz) : fleet.heading;
    fleet.heading = wrapAngle(fleet.heading + clamp(wrapAngle(desH - fleet.heading), -0.05 * dt, 0.05 * dt));
    let desSpd = Math.min(cruiseSpeed, Math.max(2.5, dist * 0.05));
    if (dist < 120) desSpd = Math.min(desSpd, Math.max(0.4, dist * 0.015));
    const px = fleet.x + Math.sin(fleet.heading) * 180, pz = fleet.z + Math.cos(fleet.heading) * 180;
    if (!isWaterSafe(px, pz)) desSpd *= 0.3;
    fleet.linearSpeedMs += (desSpd - fleet.linearSpeedMs) * Math.min(1, dt * 0.4);
    const nx = fleet.x + Math.sin(fleet.heading) * fleet.linearSpeedMs * dt;
    const nz = fleet.z + Math.cos(fleet.heading) * fleet.linearSpeedMs * dt;
    if (isWaterSafe(nx, nz)) { fleet.x = nx; fleet.z = nz; }
    if (dist < (fleet.mode === 'rejoin' ? 45 : 95)) {
      if (fleet.mode === 'rejoin') {
        // Snap theta to closest ellipse angle by scan
        let bestTh = fleet.theta, bestD = 1e9;
        for (let a = 0; a < Math.PI * 2; a += 0.01) {
          const g = patrolGuideAt(a);
          const d = Math.hypot(g.gx - fleet.x, g.gz - fleet.z);
          if (d < bestD) { bestD = d; bestTh = a; }
        }
        fleet.theta = bestTh;
        fleet.mode = 'patrol';
      } else {
        fleet.mode = 'anchor';
        fleet.linearSpeedMs = 0;
      }
    }
  } else {
    // anchor: drift to stop, keep heading
    fleet.linearSpeedMs *= Math.exp(-dt * 0.5);
  }

  const carrierById = new Map();
  for (const c of world.carriers) carrierById.set(c.id, c);

  for (const c of world.carriers) {
    c.prevX = c.x; c.prevZ = c.z;
    const off = { x: c.slotLX * Math.cos(fleet.heading) + c.slotLZ * Math.sin(fleet.heading), z: -c.slotLX * Math.sin(fleet.heading) + c.slotLZ * Math.cos(fleet.heading) };
    const slotX = fleet.x + off.x, slotZ = fleet.z + off.z;
    if (c._prevSlotX === undefined) { c._prevSlotX = slotX; c._prevSlotZ = slotZ; }
    const slotVx = (slotX - c._prevSlotX) / Math.max(1e-4, dt);
    const slotVz = (slotZ - c._prevSlotZ) / Math.max(1e-4, dt);
    c._prevSlotX = slotX; c._prevSlotZ = slotZ;
    const maxSpeed = fleet.mode === 'anchor' ? cruiseSpeed * 1.1 : cruiseSpeed * 1.85;
    steerCarrierFormation(c, slotX, slotZ, slotVx, slotVz, dt, maxSpeed, 0.055);

    // Wave heave/pitch/roll from 4-point sampling + 2nd order spring-damper
    const ch = Math.cos(c.heading), sh = Math.sin(c.heading);
    const sample = (lx, lz) => {
      const wx = c.x + lx * ch + lz * sh;
      const wz = c.z - lx * sh + lz * ch;
      return waves.length ? fastWaterHeightAt(wx, wz, waveTime, waves) : 0;
    };
    const hBow = sample(0, 135), hStern = sample(0, -135);
    const hPort = sample(26, 0), hStbd = sample(-26, 0);
    const hMid = (hBow + hStern + hPort + hStbd) * 0.25;
    const heaveT = hMid * 0.92;
    const pitchT = Math.atan2(hBow - hStern, 270) * 0.9;
    const rollT = Math.atan2(hPort - hStbd, 52) * 0.85;

    const spring = (val, vel, target, period, zeta) => {
      const wn = (2 * Math.PI) / period;
      const acc = (target - val) * wn * wn - vel * 2 * zeta * wn;
      const nv = vel + acc * dt;
      return [val + nv * dt, nv];
    };
    [c.heave, c.heaveVel] = spring(c.heave, c.heaveVel, heaveT, 8.0, 0.42);
    [c.pitch, c.pitchVel] = spring(c.pitch, c.pitchVel, pitchT, 10.0, 0.45);
    [c.roll, c.rollVel] = spring(c.roll, c.rollVel, rollT, 13.0, 0.40);

    // Smooth ship velocity estimate
    const ivx = (c.x - c.prevX) / Math.max(1e-4, dt), ivz = (c.z - c.prevZ) / Math.max(1e-4, dt);
    c.vx += (ivx - c.vx) * Math.min(1, dt * 4);
    c.vz += (ivz - c.vz) * Math.min(1, dt * 4);

    // JBD blast deflector actuation & radar & steam timers
    for (let k = 0; k < 2; k++) {
      c.jbdHold[k] = Math.max(0, (c.jbdHold[k] || 0) - dt);
      const target = c.jbdHold[k] > 0 ? 0.88 : 0;
      c.jbd[k] += clamp(target - c.jbd[k], -0.65 * dt, 1.2 * dt);
    }
  }
  // Soft hull-separation guard so 332m carriers never overlap even during aggressive station changes
  for (let i = 0; i < world.carriers.length; i++) {
    for (let j = i + 1; j < world.carriers.length; j++) {
      const a = world.carriers[i], b = world.carriers[j];
      const dx = b.x - a.x, dz = b.z - a.z;
      const d = Math.hypot(dx, dz) || 1;
      if (d < 370) {
        const push = (370 - d) * 0.25;
        const ux = dx / d, uz = dz / d;
        const nax = a.x - ux * push, naz = a.z - uz * push;
        const nbx = b.x + ux * push, nbz = b.z + uz * push;
        if (isWaterSafe(nax, naz)) { a.x = nax; a.z = naz; }
        if (isWaterSafe(nbx, nbz)) { b.x = nbx; b.z = nbz; }
      }
    }
  }

  world._carrierMap = carrierById;
  return carrierById;
}

export function createJetObject(world, opts = {}) {
  world.jetSeq = (world.jetSeq || 0) + 1;
  const code = String(301 + ((world.jetSeq - 1) % 90)).padStart(3, '0');
  const carrier = opts.carrier || world.carriers[0];
  const catIndex = opts.catIndex ?? 0;
  const cat = CATAPULTS[catIndex];
  const sOffset = cat.z0 - 3;
  const w = shipLocalToWorld(carrier, cat.x0, DECK_Y + WHEEL_CLEARANCE, sOffset - 4.9);
  const jet = {
    id: opts.id || `J${world.jetSeq}`,
    code,
    kind: 'fighter',
    team: opts.team || 'blue',
    carrierId: carrier.id,
    catIndex,
    state: 'catPre', // catPre | catRun | strike | egress | loiter | return | deckRoll | landed | player
    phase: 'assemble',
    tState: 0,
    stateTime: 0,
    x: w.x, y: w.y, z: w.z,
    vx: carrier.vx || 0, vy: 0, vz: carrier.vz || 0,
    heading: carrier.heading,
    pitch: 0,
    bank: 0,
    speed: 0,
    gear: 1, gearTarget: 1,
    hook: 0, hookTarget: 0,
    wingFold: 1, wingFoldTarget: 0,
    afterburner: 0,
    hp: 100, maxHp: 100,
    playerControlled: Boolean(opts.playerControlled),
    playerAfterLaunch: Boolean(opts.playerControlled),
    playerThrottle: 0.58,
    missionTargetX: opts.missionTargetX ?? 0,
    missionTargetZ: opts.missionTargetZ ?? 0,
    targetIds: opts.targetIds ? [...opts.targetIds] : [],
    weaponsLeft: opts.weaponsLeft ?? 4,
    releaseTimer: 0,
    runinTime: 0,
    egressTimer: 0,
    egressX: 0, egressZ: 0,
    returnTimer: 0,
    landS: 0, landE: 0, deckSpeed: 0, landTimer: 0,
    final: false,
    steamAcc: 0,
    noTargetsLeft: false,
    rapid: Boolean(opts.rapid),
    ingressDirX: 1, ingressDirZ: 0,
    landings: 0,
    kills: 0
  };
  // Compute ingress direction from carrier toward target
  const dx = carrier.x - jet.missionTargetX, dz = carrier.z - jet.missionTargetZ;
  const d = Math.hypot(dx, dz) || 1;
  jet.ingressDirX = dx / d;
  jet.ingressDirZ = dz / d;
  // Immediate JBD raise for assigned catapult
  carrier.jbdHold[catIndex] = 4.5;
  return jet;
}

export function createRedRaider(world, targetX, targetZ, laneIndex = 0) {
  world.redJetSeq = (world.redJetSeq || 0) + 1;
  const spawnX = -780 + ((world.redJetSeq % 3) - 1) * 95 + laneIndex * 45;
  const spawnZ = -1270 - laneIndex * 90;
  const heading = Math.atan2(targetX - spawnX, targetZ - spawnZ);
  const jet = {
    id: `RJ${world.redJetSeq}`,
    code: `R${20 + world.redJetSeq}`,
    kind: 'fighter',
    team: 'red',
    carrierId: null,
    state: 'raidIngress',
    phase: 'ingress',
    tState: 0,
    stateTime: 0,
    x: spawnX, y: 235, z: spawnZ,
    vx: Math.sin(heading) * 152, vy: 0, vz: Math.cos(heading) * 152,
    heading,
    pitch: 0, bank: 0,
    speed: 152,
    gear: 0, hook: 0, wingFold: 0, afterburner: 0.35,
    hp: 100, maxHp: 100,
    playerControlled: false,
    missionTargetX: targetX,
    missionTargetZ: targetZ,
    weaponsLeft: 4,
    releaseTimer: 0,
    egressX: targetX + 220,
    egressZ: -1520
  };
  world.stats.redRaidersSpawned = (world.stats.redRaidersSpawned || 0) + 1;
  return jet;
}

function stepRedRaider(world, jet, dt) {
  jet.tState += dt;
  jet.stateTime += dt;
  if (jet.state === 'raidIngress') {
    const altGoal = Math.max(150, terrainHeight(jet.x, jet.z) + 165);
    flyToward(jet, jet.missionTargetX, altGoal, jet.missionTargetZ, 152, dt, { minClearance: 38, gear: 0, afterburner: 0.3 });
    const distT = Math.hypot(jet.missionTargetX - jet.x, jet.missionTargetZ - jet.z);
    jet.releaseTimer -= dt;
    if (jet.weaponsLeft > 0 && jet.releaseTimer <= 0 && distT < 340 && jet.y > 40) {
      const ang = jet.weaponsLeft * 2.1;
      const tx = jet.missionTargetX + Math.cos(ang) * 18;
      const tz = jet.missionTargetZ + Math.sin(ang) * 18;
      world.spawnProjectile({
        kind: 'bomb', team: 'red', sourceType: 'raid', sourceId: jet.id,
        x: jet.x + Math.cos(jet.heading) * 1.4, y: jet.y - 1.8, z: jet.z,
        vx: jet.vx * 0.95, vy: Math.min(0, jet.vy), vz: jet.vz * 0.95,
        targetX: tx, targetY: terrainHeight(tx, tz), targetZ: tz,
        damage: 56, splash: 32, splashRadius: 16, glide: true, maxAge: 20
      });
      world.stats.redBombsDropped = (world.stats.redBombsDropped || 0) + 1;
      jet.weaponsLeft--;
      jet.releaseTimer = 0.42;
      world.fx({ type: 'weaponRelease', kind: 'bomb', x: jet.x, y: jet.y - 1.5, z: jet.z });
    }
    if (jet.weaponsLeft <= 0 || jet.tState > 18) {
      jet.state = 'raidEgress';
      jet.tState = 0;
      jet.egressX = jet.missionTargetX + 220;
      jet.egressZ = -1540;
    }
  } else {
    flyToward(jet, jet.egressX, 295, jet.egressZ, 168, dt, { minClearance: 35 });
    if (jet.z < -1330 || jet.tState > 40) return true; // left combat zone
  }
  return false;
}

function placeOnCarrier(jet, c, lx, ly, lz) {
  const w = shipLocalToWorld(c, lx, ly, lz);
  const oldX = jet.x, oldY = jet.y, oldZ = jet.z;
  jet.x = w.x; jet.y = w.y; jet.z = w.z;
  return { dx: jet.x - oldX, dy: jet.y - oldY, dz: jet.z - oldZ };
}

function flyToward(jet, tx, ty, tz, targetSpeed, dt, opts = {}) {
  const maxTurn = opts.maxTurn || 0.8;
  const dx = tx - jet.x, dz = tz - jet.z, dy = ty - jet.y;
  const desH = Math.atan2(dx, dz);
  const hErr = wrapAngle(desH - jet.heading);
  const tr = clamp(hErr * 1.55, -maxTurn, maxTurn);
  jet.heading = wrapAngle(jet.heading + tr * dt);
  const bankT = opts.level ? 0 : clamp(tr * 1.05, -0.95, 0.95);
  jet.bank += (bankT - jet.bank) * Math.min(1, dt * 3.2);

  const vyMaxUp = opts.vyMaxUp ?? 28, vyMaxDown = opts.vyMaxDown ?? 34;
  const vyDes = clamp(dy * 1.15, -vyMaxDown, vyMaxUp);
  jet.vy += (vyDes - jet.vy) * Math.min(1, dt * 2.6);
  jet.speed += clamp(targetSpeed - jet.speed, -24 * dt, 30 * dt);
  if (jet.speed < 45) jet.speed = 45;

  jet.x += Math.sin(jet.heading) * jet.speed * dt;
  jet.z += Math.cos(jet.heading) * jet.speed * dt;
  jet.y += jet.vy * dt;
  jet.vx = Math.sin(jet.heading) * jet.speed;
  jet.vz = Math.cos(jet.heading) * jet.speed;

  const waveY = 0;
  const ground = Math.max(terrainHeight(jet.x, jet.z), waveY);
  if (jet.y < ground + (opts.minClearance ?? 28)) {
    jet.y = ground + (opts.minClearance ?? 28);
    if (jet.vy < 2) jet.vy = 2;
  }
  if (jet.y > 1050) { jet.y = 1050; jet.vy = Math.min(jet.vy, 0); }
  jet.pitch = clamp(Math.atan2(jet.vy, Math.max(40, jet.speed)) * 1.1, -0.65, 0.68);

  jet.gear += ((opts.gear ?? 0) - jet.gear) * Math.min(1, dt * 1.6);
  jet.hook += ((opts.hook ?? 0) - jet.hook) * Math.min(1, dt * 2.5);
  jet.wingFold += ((opts.wingFold ?? 0) - jet.wingFold) * Math.min(1, dt * 2.5);
  const abT = opts.afterburner ?? (jet.speed > 175 ? 0.85 : 0.22);
  jet.afterburner += (abT - jet.afterburner) * Math.min(1, dt * 4);
}

function recoverJet(world, jet, reason = '着舰回收完成') {
  const idx = world.jets.indexOf(jet);
  if (idx >= 0) world.jets.splice(idx, 1);
  world.stats.jetsRecovered = (world.stats.jetsRecovered || 0) + 1;
  world.stats.reserveAircraft = (world.stats.reserveAircraft || 24) + 1;
  const c = world.carriers.find((cv) => cv.id === jet.carrierId);
  if (c) c.recoveries++;
  if (world.playerJetId === jet.id) world.playerJetId = null;
  world.fx({ type: 'jetRecovered', id: jet.id, x: jet.x, y: jet.y, z: jet.z });
  if (reason) world.log(`${reason}：海隼-31（机号 ${jet.code}）`, 'info');
}

function pickStrikeTargetUnit(world, jet) {
  // Choose alive enemy unit from jet targetIds nearest to mission target point
  const candidates = [];
  for (const t of jet.targetIds) {
    const info = world.getTargetInfo(t);
    if (info && info.alive && info.team !== 'blue') {
      const d = Math.hypot(info.x - jet.missionTargetX, info.z - jet.missionTargetZ);
      if (d < 420) candidates.push({ info, d });
    }
  }
  if (!candidates.length) {
    const alt = world.pickRedTargetNear(jet.missionTargetX, jet.missionTargetZ, 380, { preferTanks: true });
    if (alt) return alt;
    return null;
  }
  candidates.sort((a, b) => a.d - b.d);
  return candidates[0].info;
}

function stepPlayerJet(world, jet, dt) {
  const input = world.jetInput || { pitch: 0, turn: 0 };
  const thr = clamp(jet.playerThrottle ?? 0.58, 0, 1);
  const targetSpeed = 56 + thr * 155;
  jet.speed += clamp(targetSpeed - jet.speed, -22 * dt, 28 * dt);

  const pitchIn = clamp(input.pitch || 0, -1, 1);
  const turnIn = clamp(input.turn || 0, -1, 1);
  // Auto-level in pitch gently; turn banks roll aircraft and yaws heading
  jet.pitch += pitchIn * 1.15 * dt;
  jet.pitch *= Math.exp(-dt * (Math.abs(pitchIn) > 0.05 ? 0.25 : 0.85));
  jet.pitch = clamp(jet.pitch, -0.85, 0.8);
  const bankT = turnIn * 0.85;
  jet.bank += (bankT - jet.bank) * Math.min(1, dt * 3.5);
  const turnRate = turnIn * 0.72 * Math.cos(clamp(jet.pitch, -0.6, 0.6));
  jet.heading = wrapAngle(jet.heading + turnRate * dt);

  const cp = Math.cos(jet.pitch);
  jet.vx = Math.sin(jet.heading) * jet.speed * cp;
  jet.vz = Math.cos(jet.heading) * jet.speed * cp;
  jet.vy = Math.sin(jet.pitch) * jet.speed + (Math.cos(jet.pitch) - 1) * 6;
  jet.x += jet.vx * dt;
  jet.y += jet.vy * dt;
  jet.z += jet.vz * dt;

  // Soft terrain & sea floor
  const floor = Math.max(terrainHeight(jet.x, jet.z), 0) + 15;
  if (jet.y < floor) { jet.y = floor; jet.pitch = Math.max(jet.pitch, 0.08); jet.vy = Math.max(jet.vy, 2); }
  if (jet.y > 1150) { jet.y = 1150; jet.pitch = Math.min(jet.pitch, 0); }
  // Soft combat area boundary
  if (Math.abs(jet.x - 200) > 2800) { jet.heading = wrapAngle(jet.heading + (jet.x > 200 ? 1.2 : -1.2) * dt); }
  if (Math.abs(jet.z) > 2800) { jet.heading = wrapAngle(jet.heading + (jet.z > 0 ? 1.2 : -1.2) * dt); }

  jet.afterburner += ((thr > 0.8 ? 1.0 : 0.15 + thr * 0.4) - jet.afterburner) * Math.min(1, dt * 4);
  jet.gear += ((jet.gearTarget ?? 0) - jet.gear) * Math.min(1, dt * 1.8);
  jet.hook += ((jet.hookTarget ?? 0) - jet.hook) * Math.min(1, dt * 2.5);
  jet.wingFold += (0 - jet.wingFold) * Math.min(1, dt * 3);

  // Manual landing check on home/nearest carrier
  for (const c of world.carriers) {
    const loc = worldToShipLocal(c, jet.x, jet.y, jet.z);
    const { s, e } = (function (lx, lz) {
      const a = LANDING.angleDeg * DEG, sa = Math.sin(a), ca = Math.cos(a);
      const ddx = lx - LANDING.ox, ddz = lz - LANDING.oz;
      return { s: ddx * sa + ddz * ca, e: ddx * ca - ddz * sa };
    })(loc.x, loc.z);
    const touchY = DECK_Y + WHEEL_CLEARANCE;
    if (Math.abs(e) < 13 && s > LANDING.sStart && s < LANDING.sEnd && loc.y <= touchY + 1.1 && jet.speed < 88 && Math.abs(jet.pitch) < 0.3) {
      jet.state = 'deckRoll';
      jet.landS = s; jet.landE = e; jet.deckSpeed = jet.speed; jet.tState = 0;
      jet.playerControlled = false;
      if (world.playerJetId === jet.id) world.playerJetId = null;
      world.stats.landings++;
      world.fx({ type: 'hookCatch', x: jet.x, y: jet.y, z: jet.z });
      world.log(`手动驾驶着舰成功！海隼-31（机号 ${jet.code}）挂上阻拦索`, 'good');
      break;
    }
  }
}

export function stepJets(world, dt, env = {}) {
  const waves = env.waves || [];
  void waves;
  // 1. Process launch queue with per-carrier catapult spacing
  if (world.launchQueue && world.launchQueue.length) {
    const remaining = [];
    for (const task of world.launchQueue) {
      task.delay -= dt;
      if (task.delay > 0) { remaining.push(task); continue; }
      const c = world.carriers.find((cv) => cv.id === task.carrierId) || world.carriers[0];
      // Choose free bow catapult (fewer active jets on it)
      let bestCat = 0, bestLoad = 999;
      for (let k = 0; k < 2; k++) {
        let load = 0;
        for (const j of world.jets) if (j.carrierId === c.id && j.catIndex === k && (j.state === 'catPre' || j.state === 'catRun')) load++;
        if (load < bestLoad) { bestLoad = load; bestCat = k; }
      }
      if (bestLoad > 0) { task.delay = 0.6; remaining.push(task); continue; }
      const jet = createJetObject(world, {
        carrier: c,
        catIndex: bestCat,
        missionTargetX: task.targetX,
        missionTargetZ: task.targetZ,
        targetIds: task.targetIds,
        playerControlled: Boolean(task.playerControlled),
        rapid: Boolean(task.rapid)
      });
      jet.code = String(301 + ((world.jetSeq - 1) % 90));
      if (task.playerControlled) world.playerJetId = jet.id;
      world.jets.push(jet);
      world.fx({ type: 'catPre', jetId: jet.id, carrierId: c.id, x: jet.x, y: jet.y, z: jet.z });
      world.log(`CV-${c.hullNumber}「${c.name}」${bestCat + 1} 号弹射器：海隼-31（机号 ${jet.code}）进入弹射准备`, 'air');
    }
    world.launchQueue = remaining;
  }

  const toRemove = new Set();
  for (const jet of [...world.jets]) {
    if (jet.team === 'red') {
      if (jet.hp <= 0) {
        world.stats.redRaidersShotDown = (world.stats.redRaidersShotDown || 0) + 1;
        world.fx({ type: 'redJetDown', id: jet.id, x: jet.x, y: jet.y, z: jet.z });
        world.log(`蓝军防空击落红军来袭战机（编号 ${jet.code}），累计击落 ${world.stats.redRaidersShotDown} 架！`, 'good');
        toRemove.add(jet);
      } else if (stepRedRaider(world, jet, dt)) {
        world.stats.redRaidersEscaped = (world.stats.redRaidersEscaped || 0) + 1;
        toRemove.add(jet);
      }
      continue;
    }
    if (jet.hp <= 0 && jet.state !== 'deckRoll' && jet.state !== 'landed') {
      world.stats.jetsLost = (world.stats.jetsLost || 0) + 1;
      world.fx({ type: 'jetDown', id: jet.id, x: jet.x, y: jet.y, z: jet.z });
      world.log(`海隼-31（机号 ${jet.code}）被防空火力击落！`, 'bad');
      if (world.playerJetId === jet.id) {
        world.playerJetId = null;
        world.fx({ type: 'playerJetDown', x: jet.x, y: jet.y, z: jet.z });
      }
      toRemove.add(jet);
      continue;
    }

    if (jet.state === 'catPre') {
      const c = world.carriers.find((cv) => cv.id === jet.carrierId) || world.carriers[0];
      jet.tState += dt;
      const dur = jet.rapid ? 0.75 : 2.2;
      const cat = CATAPULTS[jet.catIndex];
      const localZ = (cat.z0 - 3) - 4.9;
      const oldX = jet.x, oldY = jet.y, oldZ = jet.z;
      const w = shipLocalToWorld(c, cat.x0, DECK_Y + WHEEL_CLEARANCE, localZ);
      jet.x = w.x; jet.y = w.y; jet.z = w.z;
      jet.vx = (jet.x - oldX) / Math.max(1e-4, dt);
      jet.vy = (jet.y - oldY) / Math.max(1e-4, dt);
      jet.vz = (jet.z - oldZ) / Math.max(1e-4, dt);
      jet.heading = wrapAngle(c.heading + Math.atan2(cat.dx, cat.dz));
      jet.pitch = c.pitch;
      jet.bank = 0;
      jet.wingFold = clamp(1 - jet.tState / 0.85, 0, 1);
      jet.gear = 1; jet.hook = 0;
      jet.afterburner = clamp((jet.tState - dur * 0.45) / (dur * 0.5), 0, 1) * 0.95;
      c.jbdHold[jet.catIndex] = 4.0;
      jet.steamAcc += dt;
      if (jet.steamAcc > 0.1) {
        jet.steamAcc = 0;
        const sp = shipLocalToWorld(c, cat.x0, DECK_Y + 0.5, cat.z0 + (jet.tState / dur) * 8);
        world.fx({ type: 'catSteam', x: sp.x, y: sp.y, z: sp.z, power: 0.6 });
      }
      if (jet.tState >= dur) { jet.state = 'catRun'; jet.tState = 0; jet.catDist = 0; jet.catSpeed = 3.0; }
    } else if (jet.state === 'catRun') {
      const c = world.carriers.find((cv) => cv.id === jet.carrierId) || world.carriers[0];
      const cat = CATAPULTS[jet.catIndex];
      const runLen = cat.stroke + 3;
      const vend = 76;
      const acc = (vend * vend - 9) / (2 * runLen);
      jet.catSpeed = Math.min(vend, jet.catSpeed + acc * dt);
      jet.catDist += jet.catSpeed * dt;
      const distClamped = Math.min(runLen, jet.catDist);
      const localZ = (cat.z0 - 3) + distClamped - 4.9;
      const prevX = jet.x, prevY = jet.y, prevZ = jet.z;
      const w = shipLocalToWorld(c, cat.x0, DECK_Y + WHEEL_CLEARANCE, localZ);
      jet.x = w.x; jet.y = w.y; jet.z = w.z;
      jet.vx = (jet.x - prevX) / Math.max(1e-4, dt);
      jet.vy = (jet.y - prevY) / Math.max(1e-4, dt);
      jet.vz = (jet.z - prevZ) / Math.max(1e-4, dt);
      jet.heading = wrapAngle(c.heading + Math.atan2(cat.dx, cat.dz));
      jet.pitch = c.pitch + 0.055;
      jet.bank = 0;
      jet.wingFold = 0; jet.gear = 1; jet.hook = 0; jet.afterburner = 1.1;
      c.jbdHold[jet.catIndex] = 3.2;
      jet.steamAcc += dt;
      if (jet.steamAcc > 0.07) {
        jet.steamAcc = 0;
        const sp = shipLocalToWorld(c, cat.x0, DECK_Y + 0.4, (cat.z0 - 3) + distClamped - 3);
        world.fx({ type: 'catSteam', x: sp.x, y: sp.y, z: sp.z, power: 1.0 });
      }
      if (jet.catDist >= runLen) {
        // Bow liftoff!
        jet.speed = Math.max(72, Math.hypot(jet.vx, jet.vz));
        jet.vy = Math.max(jet.vy, 6.5);
        jet.vy = jet.vy * 0.4 + 6.5;
        jet.pitch = 0.12;
        jet.state = jet.playerAfterLaunch ? 'player' : 'strike';
        jet.playerControlled = jet.playerAfterLaunch;
        jet.playerAfterLaunch = false;
        jet.tState = 0; jet.stateTime = 0;
        jet.phase = 'assemble';
        world.stats.sorties++;
        c.launches++;
        if (jet.playerControlled) world.playerJetId = jet.id;
        world.fx({ type: 'liftoff', jetId: jet.id, x: jet.x, y: jet.y, z: jet.z });
        world.log(`CV-${c.hullNumber} 弹射起飞成功：海隼-31（机号 ${jet.code}）${jet.playerControlled ? '（手动驾驶接管）' : '执行对地突击'}`, 'air');
      }
    } else {
      jet.stateTime = (jet.stateTime || 0) + dt;
      jet.tState += dt;

      if (jet.state === 'strike') {
        // Refresh target availability periodically
        jet.retargetTimer = (jet.retargetTimer || 0) - dt;
        if (jet.retargetTimer <= 0) {
          jet.retargetTimer = 1.2;
          const near = world.pickRedTargetNear(jet.missionTargetX, jet.missionTargetZ, 340, { preferTanks: true });
          if (!near) {
            // Find another enemy cluster on the island/map if we still have weapons
            const globalAlt = jet.weaponsLeft > 0 ? world.findBestStrikeCluster({ excludeX: jet.missionTargetX, excludeZ: jet.missionTargetZ, minSep: 320 }) : null;
            if (globalAlt) {
              jet.missionTargetX = globalAlt.x;
              jet.missionTargetZ = globalAlt.z;
              jet.targetIds = globalAlt.targetIds;
            } else {
              jet.noTargetsLeft = true;
            }
          }
        }

        const distT = Math.hypot(jet.missionTargetX - jet.x, jet.missionTargetZ - jet.z);
        if (jet.phase === 'assemble') {
          const wpX = jet.missionTargetX + jet.ingressDirX * 760;
          const wpZ = jet.missionTargetZ + jet.ingressDirZ * 760;
          flyToward(jet, wpX, 265, wpZ, 162, dt);
          if (Math.hypot(wpX - jet.x, wpZ - jet.z) < 190 || distT < 620) {
            jet.phase = 'runin';
            jet.runinTime = 0;
          }
        } else {
          jet.runinTime += dt;
          const fx0 = Math.sin(jet.heading), fz0 = Math.cos(jet.heading);
          const aimX = jet.missionTargetX + fx0 * 360;
          const aimZ = jet.missionTargetZ + fz0 * 360;
          const altGoal = clamp(132 + Math.max(0, distT - 260) * 0.14, 132, 265);
          flyToward(jet, aimX, altGoal, aimZ, 158, dt);

          jet.releaseTimer -= dt;
          if (jet.weaponsLeft > 0 && jet.releaseTimer <= 0 && distT < 530 && jet.y > 45) {
            const tgt = pickStrikeTargetUnit(world, jet);
            if (tgt) {
              const kind = jet.releaseIndex === undefined ? 'missile' : (jet.releaseIndex % 2 === 0 ? 'missile' : 'bomb');
              jet.releaseIndex = (jet.releaseIndex || 0) + 1;
              const side = (jet.weaponsLeft % 2 === 0 ? 1 : -1) * 1.3;
              const rx = jet.x + Math.cos(jet.heading) * side, rz = jet.z - Math.sin(jet.heading) * side;
              const py = jet.y - 1.8;
              const targetKey = `${tgt.kind}:${tgt.ref.id}`;
              if (kind === 'missile') {
                world.spawnProjectile({
                  kind: 'missile', team: 'blue', sourceType: 'air', sourceId: jet.id,
                  x: rx, y: py, z: rz,
                  vx: Math.sin(jet.heading) * (jet.speed + 45), vy: -3, vz: Math.cos(jet.heading) * (jet.speed + 45),
                  targetX: tgt.x, targetY: tgt.y + 1.5, targetZ: tgt.z,
                  targetKey, damage: 115, splash: 62, splashRadius: 16, maxAge: 22
                });
                world.stats.missilesFired++;
              } else {
                world.spawnProjectile({
                  kind: 'bomb', team: 'blue', sourceType: 'air', sourceId: jet.id,
                  x: rx, y: py, z: rz,
                  vx: jet.vx * 0.96, vy: Math.min(0, jet.vy), vz: jet.vz * 0.96,
                  targetX: tgt.x, targetY: tgt.y, targetZ: tgt.z,
                  targetKey, damage: 130, splash: 95, splashRadius: 23, glide: true, maxAge: 30
                });
                world.stats.bombsDropped++;
              }
              jet.weaponsLeft--;
              jet.releaseTimer = 0.52;
              world.fx({ type: 'weaponRelease', kind, x: rx, y: py, z: rz });
            } else {
              jet.releaseTimer = 0.8;
            }
          }

          if (jet.weaponsLeft <= 0 || jet.noTargetsLeft || jet.runinTime > 11.5) {
            jet.state = 'egress';
            jet.egressTimer = 0;
            jet.egressX = jet.missionTargetX + jet.ingressDirX * 1050;
            jet.egressZ = jet.missionTargetZ + jet.ingressDirZ * 1050;
          }
        }
      } else if (jet.state === 'egress') {
        jet.egressTimer += dt;
        flyToward(jet, jet.egressX, 330, jet.egressZ, 168, dt);
        if (jet.egressTimer > 6.5) {
          if (world.params.autoReturnJets !== false) {
            jet.state = 'return'; jet.returnTimer = 0; jet.final = false;
          } else {
            jet.state = 'loiter'; jet.loiterAngle = Math.atan2(jet.z - cZof(world, jet), jet.x - cXof(world, jet));
          }
        }
      } else if (jet.state === 'loiter') {
        const c = world.carriers.find((cv) => cv.id === jet.carrierId) || world.carriers[0];
        jet.loiterAngle = (jet.loiterAngle || 0) + dt * 0.24;
        const ox = c.x + Math.cos(jet.loiterAngle) * 540;
        const oz = c.z + Math.sin(jet.loiterAngle) * 540;
        flyToward(jet, ox, c.heave + 300, oz, 125, dt);
      } else if (jet.state === 'return') {
        jet.returnTimer += dt;
        if (jet.returnTimer > 125) {
          recoverJet(world, jet, '超时引导转入机库回收');
          toRemove.add(jet);
          continue;
        }
        const c = world.carriers.find((cv) => cv.id === jet.carrierId) || world.carriers[0];
        const loc = worldToShipLocal(c, jet.x, jet.y, jet.z);
        const a = LANDING.angleDeg * DEG, sa = Math.sin(a), ca = Math.cos(a);
        const dxL = loc.x - LANDING.ox, dzL = loc.z - LANDING.oz;
        const s = dxL * sa + dzL * ca;
        const e = dxL * ca - dzL * sa;
        const touchLocalY = DECK_Y + WHEEL_CLEARANCE;
        const sGate = LANDING.sTd - 620; // approach gate 620m astern of touchdown

        if (!jet.final) {
          // Local-space velocity servo toward approach gate (nose aligned with velocity vector)
          const gateLx = LANDING.ox + sa * sGate, gateLz = LANDING.oz + ca * sGate;
          const gateLy = touchLocalY + 620 * TAN_GS;
          let vxL = gateLx - loc.x, vyL = gateLy - loc.y, vzL = gateLz - loc.z;
          const dL = Math.hypot(vxL, vyL, vzL) || 1;
          const spd = clamp(dL * 0.55, 68, 128);
          vxL = (vxL / dL) * spd; vyL = (vyL / dL) * spd; vzL = (vzL / dL) * spd;
          // Desired world velocity = rotate local velocity by ship heading + carrier velocity
          const ch = Math.cos(c.heading), sh = Math.sin(c.heading);
          const wVxDes = vxL * ch + vzL * sh + (c.vx || 0);
          const wVzDes = -vxL * sh + vzL * ch + (c.vz || 0);
          const wVyDes = vyL + (c.heaveVel || 0) + 6; // slight extra sink/height gravity offset compensation
          // Blend rate depends on distance so jet curves smoothly rather than snapping velocity
          const blend = Math.min(1, dt * 2.2);
          jet.vx += (wVxDes - jet.vx) * blend;
          jet.vy += (wVyDes - jet.vy) * Math.min(1, dt * 2.8);
          jet.vz += (wVzDes - jet.vz) * blend;
          jet.x += jet.vx * dt;
          jet.y += jet.vy * dt;
          jet.z += jet.vz * dt;

          // Keep clear of terrain hills while en route to gate
          const th = terrainHeight(jet.x, jet.z);
          if (th > 0.5 && jet.y < th + 32) { jet.y = th + 32; jet.vy = Math.max(jet.vy, 2); }

          const hs = Math.hypot(jet.vx, jet.vz) || 1;
          const newH = hs > 5 ? Math.atan2(jet.vx, jet.vz) : jet.heading;
          const hRate = wrapAngle(newH - jet.heading) / Math.max(1e-4, dt);
          jet.heading = newH;
          jet.bank += (clamp(hRate * 0.55, -0.75, 0.75) - jet.bank) * Math.min(1, dt * 4);
          jet.pitch = clamp(Math.atan2(jet.vy, Math.max(30, hs)), -0.45, 0.4);
          jet.speed = Math.hypot(jet.vx, jet.vz) || spd;
          jet.gear += (1 - jet.gear) * Math.min(1, dt * 1.4);
          jet.hook += (1 - jet.hook) * Math.min(1, dt * 2);
          jet.wingFold += (0 - jet.wingFold) * Math.min(1, dt * 2.5);
          jet.afterburner = jet.speed < 75 ? 0.35 : 0.15;

          const locAfter = worldToShipLocal(c, jet.x, jet.y, jet.z);
          const dxa = locAfter.x - LANDING.ox, dza = locAfter.z - LANDING.oz;
          const sA = dxa * sa + dza * ca, eA = dxa * ca - dza * sa;
          if (Math.abs(sA - sGate) < 60 && Math.abs(eA) < 32 && jet.returnTimer < 118) {
            jet.final = true;
            jet.retS = sA;
            jet.retE = eA;
            jet.retH = locAfter.y - touchLocalY; // height above touchdown datum
          }
        } else {
          // Final approach: exact (s, e, h) servoing in ship-local frame -> guaranteed touchdown at sTd
          const vS = 66.5;
          jet.retS = (jet.retS ?? s) + vS * dt;
          jet.retE = (jet.retE ?? e) + clamp(-(jet.retE ?? e) * 0.95, -22, 22) * dt;
          const hDes = Math.max(0, LANDING.sTd - jet.retS) * TAN_GS;
          const vyRel = -(vS * TAN_GS) + (hDes - (jet.retH ?? loc.y - touchLocalY)) * 1.6;
          jet.retH = (jet.retH ?? (loc.y - touchLocalY)) + vyRel * dt;

          const lxz = {
            x: LANDING.ox + sa * jet.retS + ca * jet.retE,
            z: LANDING.oz + ca * jet.retS - sa * jet.retE
          };
          const prevX = jet.x, prevY = jet.y, prevZ = jet.z;
          const w = shipLocalToWorld(c, lxz.x, touchLocalY + Math.max(0, jet.retH), lxz.z);
          jet.x = w.x; jet.y = w.y; jet.z = w.z;
          jet.vx = (jet.x - prevX) / Math.max(1e-4, dt);
          jet.vy = (jet.y - prevY) / Math.max(1e-4, dt);
          jet.vz = (jet.z - prevZ) / Math.max(1e-4, dt);
          jet.heading = wrapAngle(c.heading + LANDING.angleDeg * DEG + clamp(-(jet.retE || 0) * 0.01, -0.08, 0.08));
          jet.bank += (0 - jet.bank) * Math.min(1, dt * 4);
          jet.pitch = Math.max(0.045, c.pitch * 0.3);
          jet.speed = vS;
          jet.gear = 1; jet.hook = 1; jet.wingFold = 0;
          jet.afterburner = jet.retS > LANDING.sTd - 70 ? 0.3 : 0.06;

          if (jet.retS >= LANDING.sTd - 4) {
            jet.state = 'deckRoll';
            jet.landS = jet.retS;
            jet.landE = clamp(jet.retE || 0, -2.5, 2.5);
            jet.deckSpeed = vS;
            jet.landings++;
            jet.stateTime = 0;
            jet.gear = 1; jet.hook = 1;
            world.stats.landings++;
            world.fx({ type: 'hookCatch', x: jet.x, y: jet.y, z: jet.z });
            world.log(`海隼-31（机号 ${jet.code}）在 CV-${c.hullNumber} 挂上阻拦索`, 'good');
          }
        }
      } else if (jet.state === 'deckRoll') {
        const c = world.carriers.find((cv) => cv.id === jet.carrierId) || world.carriers[0];
        jet.deckSpeed = Math.max(0, jet.deckSpeed - 33 * dt);
        jet.landS += jet.deckSpeed * dt;
        jet.landE *= Math.exp(-dt * 3.5);
        const l = (function (s, e) {
          const a = LANDING.angleDeg * DEG;
          return {
            x: LANDING.ox + Math.sin(a) * s + Math.cos(a) * e,
            z: LANDING.oz + Math.cos(a) * s - Math.sin(a) * e
          };
        })(jet.landS, jet.landE);
        const touchLocalY = DECK_Y + WHEEL_CLEARANCE + Math.sin(jet.stateTime * 16) * 0.05 * Math.exp(-jet.stateTime * 2);
        placeOnCarrier(jet, c, l.x, touchLocalY, l.z);
        jet.heading = wrapAngle(c.heading + LANDING.angleDeg * DEG);
        jet.pitch = c.pitch;
        jet.bank = 0;
        jet.gear = 1; jet.hook = 1; jet.afterburner = 0;
        if (jet.deckSpeed <= 0.15) {
          jet.state = 'landed';
          jet.landTimer = 0;
          jet.stateTime = 0;
        }
      } else if (jet.state === 'landed') {
        const c = world.carriers.find((cv) => cv.id === jet.carrierId) || world.carriers[0];
        jet.landTimer += dt;
        if (jet.landTimer < 2.2) jet.landS += 5.5 * dt;
        const l = (function (s, e) {
          const a = LANDING.angleDeg * DEG;
          return {
            x: LANDING.ox + Math.sin(a) * s + Math.cos(a) * e,
            z: LANDING.oz + Math.cos(a) * s - Math.sin(a) * e
          };
        })(jet.landS, jet.landE);
        placeOnCarrier(jet, c, l.x, DECK_Y + WHEEL_CLEARANCE, l.z);
        jet.heading = wrapAngle(c.heading + LANDING.angleDeg * DEG);
        jet.pitch = c.pitch; jet.bank = 0;
        jet.wingFold = clamp((jet.landTimer - 0.3) / 2.0, 0, 1);
        jet.hook = clamp(1 - (jet.landTimer - 1.5) / 1.5, 0, 1);
        jet.gear = 1; jet.afterburner = 0;
        if (jet.landTimer >= 5.5) {
          recoverJet(world, jet, null);
          toRemove.add(jet);
        }
      } else if (jet.state === 'player') {
        stepPlayerJet(world, jet, dt);
      }
    }
  }

  // Damaged jets trail visible dark smoke (always anchored to a real flying aircraft)
  for (const j of world.jets) {
    if (j.hp > 0 && j.hp < 60 && (j.state === 'strike' || j.state === 'egress' || j.state === 'loiter' || j.state === 'player' || j.state === 'return')) {
      j.dmgSmokeAcc = (j.dmgSmokeAcc || 0) + dt;
      if (j.dmgSmokeAcc > 0.09) {
        j.dmgSmokeAcc = 0;
        world.fx({ type: 'jetDamageSmoke', x: j.x, y: j.y - 0.6, z: j.z });
      }
    }
  }

  if (toRemove.size) world.jets = world.jets.filter((j) => !toRemove.has(j));
}

function cXof(world, jet) {
  const c = world.carriers.find((cv) => cv.id === jet.carrierId) || world.carriers[0];
  return c ? c.x : 0;
}
function cZof(world, jet) {
  const c = world.carriers.find((cv) => cv.id === jet.carrierId) || world.carriers[0];
  return c ? c.z : 0;
}

export function returnJetsHome(world, jetId = null) {
  let count = 0;
  for (const j of world.jets) {
    if (jetId && j.id !== jetId) continue;
    if (j.team === 'red') continue;
    if (j.state === 'strike' || j.state === 'egress' || j.state === 'loiter' || j.state === 'player' || j.state === 'return') {
      j.state = 'return';
      j.returnTimer = 0;
      j.final = false;
      j.playerControlled = false;
      j.playerAfterLaunch = false;
      if (world.playerJetId === j.id) {
        world.playerJetId = null;
        world.fx({ type: 'playerJetAutoReturn', id: j.id });
      }
      count++;
    }
  }
  return count;
}
