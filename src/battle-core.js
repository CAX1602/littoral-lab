import { terrainHeight, slopeAt, isNavigableWater, coastLineX } from './terrain-math.js';
import { fastWaterHeightAt } from './waves-math.js';
import { createInitialStructures, createInitialTankSpecs, findNearestTankLand, mulberry32 } from './battle-layout.js';
import {
  clamp, wrapAngle, solveBallisticVelocity, shipLocalToWorld,
  findNavigablePoint, GRAVITY
} from './battle-math.js';
import { createInitialCarriers, createInitialFleet, stepCarriers, stepJets, returnJetsHome, createRedRaider, FLEET_PATROL } from './naval-air.js';

const SHELL_V0_AI = 178;
const SHELL_V0_PLAYER = 235;
const AI_RANGE = 740;
const TANK_MIN_ELEV = -0.1; // ~ -5.7 deg depression
const TANK_MAX_ELEV = 0.28; // ~ +16 deg max direct-fire elevation (never lob at sky)

export function createBattleWorld(opts = {}) {
  const world = {
    time: 0,
    waveTime: 0,
    seed: opts.seed ?? 20261230,
    rng: mulberry32(opts.seed ?? 20261230),
    tanks: [],
    structures: [],
    carriers: [],
    fleet: null,
    jets: [],
    projectiles: [],
    launchQueue: [],
    fxEvents: [],
    logs: [],
    params: {
      aiBattle: true,
      autoReinforce: true,
      fleetSpeedKn: 14,
      autoReturnJets: true,
      blueAirDefense: true,
      redRaids: true
    },
    stats: {},
    tankInput: { throttle: 0, steer: 0, turretWorldHeading: null, barrelPitch: null, firing: false, aimPoint: null },
    jetInput: { pitch: 0, turn: 0 },
    tankAutoAim: true,
    playerTankId: null,
    playerJetId: null,
    onLog: null,
    jetSeq: 0,
    tankBlueSeq: 0,
    tankRedSeq: 0,
    projectileSeq: 0,
    reinTimer: 30,
    _fxCounts: {},
    _logsTotal: 0
  };

  const R = () => world.rng();
  const RA = () => (world.rngAirDef ? world.rngAirDef() : world.rng());

  world.fx = (ev) => {
    world._fxCounts[ev.type] = (world._fxCounts[ev.type] || 0) + 1;
    world.fxEvents.push(ev);
    if (world.fxEvents.length > 900) world.fxEvents.splice(0, world.fxEvents.length - 900);
  };

  world.log = (text, tone = 'info') => {
    world._logsTotal++;
    const entry = { t: world.time, text, tone, id: world._logsTotal };
    world.logs.push(entry);
    if (world.logs.length > 90) world.logs.shift();
    if (world.onLog) world.onLog(entry);
  };

  world.getTargetInfo = (key) => {
    if (!key || typeof key !== 'string') return null;
    const idx = key.indexOf(':');
    if (idx < 0) return null;
    const kind = key.slice(0, idx);
    const id = key.slice(idx + 1);
    if (kind === 'tank') {
      const t = world._tankMap ? world._tankMap.get(id) : world.tanks.find((x) => x.id === id);
      if (!t) return null;
      return { kind: 'tank', ref: t, id: t.id, key: `tank:${t.id}`, x: t.x, y: t.y + 1.4, z: t.z, team: t.team, hp: t.hp, alive: t.alive };
    }
    if (kind === 'structure') {
      const s = world._structMap ? world._structMap.get(id) : world.structures.find((x) => x.id === id);
      if (!s) return null;
      return { kind: 'structure', ref: s, id: s.id, key: `structure:${s.id}`, x: s.x, y: s.y + s.h * 0.5, z: s.z, team: s.team, hp: s.hp, alive: s.alive };
    }
    return null;
  };

  world.pickRedTargetNear = (x, z, radius = 300, opts = {}) => {
    let best = null, bestScore = 1e9;
    for (const t of world.tanks) {
      if (!t.alive || t.team !== 'red') continue;
      const d = Math.hypot(t.x - x, t.z - z);
      if (d > radius) continue;
      const score = d * (opts.preferTanks === false ? 1 : 0.85) + (t.hp < 40 ? -12 : 0);
      if (score < bestScore) { bestScore = score; best = { kind: 'tank', ref: t, id: t.id, key: `tank:${t.id}`, x: t.x, y: t.y + 1.3, z: t.z, team: 'red', alive: true }; }
    }
    if (best && opts.preferTanks !== false) return best;
    for (const s of world.structures) {
      if (!s.alive || s.team !== 'red') continue;
      const d = Math.hypot(s.x - x, s.z - z);
      if (d > radius * 0.85) continue;
      const w = s.kind === 'aa' ? 0.6 : 1.0;
      const score = d * w + 35;
      if (score < bestScore) { bestScore = score; best = { kind: 'structure', ref: s, id: s.id, key: `structure:${s.id}`, x: s.x, y: s.y + s.h * 0.5, z: s.z, team: 'red', alive: true }; }
    }
    return best;
  };

  world.findBestStrikeCluster = (opts = {}) => {
    let bestT = null, bestScore = -1;
    for (const t of world.tanks) {
      if (!t.alive || t.team !== 'red') continue;
      if (opts.excludeX !== undefined) {
        const de = Math.hypot(t.x - opts.excludeX, t.z - opts.excludeZ);
        if (de < (opts.minSep || 300)) continue;
      }
      let neighbors = 0;
      for (const o of world.tanks) {
        if (!o.alive || o.team !== 'red') continue;
        if ((o.x - t.x) ** 2 + (o.z - t.z) ** 2 < 145 * 145) neighbors++;
      }
      const score = neighbors * 10 + (t.hasOrder ? 2 : 0);
      if (score > bestScore) { bestScore = score; bestT = t; }
    }
    if (bestT) {
      const targetIds = [];
      for (const o of world.tanks) {
        if (o.alive && o.team === 'red' && Math.hypot(o.x - bestT.x, o.z - bestT.z) < 260) targetIds.push(`tank:${o.id}`);
      }
      return { x: bestT.x, z: bestT.z, targetIds: targetIds.slice(0, 16), label: bestT.name };
    }
    // Fallback to alive red structure (AA, depot, HQ...)
    for (const s of world.structures) {
      if (s.alive && s.team === 'red') {
        return { x: s.x, z: s.z, targetIds: [`structure:${s.id}`], label: s.name };
      }
    }
    return null;
  };

  function rebuildMaps() {
    world._tankMap = new Map(world.tanks.map((t) => [t.id, t]));
    world._structMap = new Map(world.structures.map((s) => [s.id, s]));
  }

  world.reset = () => {
    world.time = 0;
    world.rng = mulberry32(world.seed);
    world.structures = createInitialStructures();
    world.carriers = createInitialCarriers();
    world.fleet = createInitialFleet();
    world.jets = [];
    world.projectiles = [];
    world.launchQueue = [];
    world.fxEvents = [];
    world.logs = [];
    world.jetSeq = 0;
    world.tankBlueSeq = 0;
    world.tankRedSeq = 0;
    world.projectileSeq = 0;
    world.rngAirDef = mulberry32(world.seed + 991);
    world.redJetSeq = 0;
    world.reinTimer = 30;
    world.raidTimer = 12;
    world.playerTankId = null;
    world.playerJetId = null;
    world._fxCounts = {};
    world.stats = {
      blueKills: 0, redKills: 0, blueLost: 0, redLost: 0, airKills: 0,
      sorties: 0, airstrikesCalled: 0, bombsDropped: 0, missilesFired: 0,
      tankShots: 0, landings: 0, jetsRecovered: 0, jetsLost: 0,
      structuresDestroyed: 0, reserveAircraft: 24, startBlue: 16, startRed: 20,
      explosions: 0, samLaunched: 0, samHits: 0, samAirbursts: 0,
      blueSamLaunched: 0, redRaidersSpawned: 0, redRaidersShotDown: 0, redRaidersEscaped: 0,
      redBombsDropped: 0, interceptedProjectiles: 0, blueDamageFromRaids: 0, friendlyFireJetDamage: 0,
      redShoreShellsFired: 0
    };
    world.tanks = [];
    for (const spec of createInitialTankSpecs()) {
      spawnTankFromSpec(spec);
    }
    rebuildMaps();
    world.log('红蓝装甲集群已在滨海平原展开，3 艘航母编队正在近海巡航。点击「呼叫舰载机空袭」立即发动多航母联合空袭！', 'good');
    return world;
  };

  function spawnTankFromSpec(spec) {
    world._tankMap = null;
    let code;
    if (spec.team === 'blue') {
      world.tankBlueSeq = Math.max(world.tankBlueSeq + 1, Number(spec.code ? spec.code.split('-')[1] : 0) || 0);
      code = `B-${String(world.tankBlueSeq).padStart(2, '0')}`;
      // Preserve exact initial codes when tankBlueSeq matches sequence
      if (spec.code && world.tanks.filter((t) => t.team === 'blue').length < 16) code = spec.code;
    } else {
      world.tankRedSeq = Math.max(world.tankRedSeq + 1, Number(spec.code ? spec.code.split('-')[1] : 0) || 0);
      code = `R-${String(world.tankRedSeq).padStart(2, '0')}`;
      if (spec.code && world.tanks.filter((t) => t.team === 'red').length < 20) code = spec.code;
    }
    const id = `T_${spec.team}_${world.tanks.length}_${Math.floor(R() * 1e6)}`;
    const tank = {
      id,
      code,
      name: spec.name || (spec.team === 'blue' ? '蓝军主战坦克' : '红军主战坦克'),
      team: spec.team,
      x: spec.x, z: spec.z,
      y: terrainHeight(spec.x, spec.z),
      heading: spec.heading || 0,
      pitch: 0, roll: 0,
      turretYaw: 0,
      barrelPitch: 0.02,
      speed: 0,
      vx: 0, vz: 0,
      hp: 100, maxHp: 100,
      alive: true,
      deathTime: -1,
      recoil: 0,
      cooldown: 1.2 + R() * 2.5,
      reloadTime: 3.8,
      kills: 0,
      mode: 'ai', // 'ai' | 'order' | 'player'
      hasOrder: false,
      orderX: spec.x, orderZ: spec.z,
      guardX: spec.x, guardZ: spec.z,
      targetKey: null,
      targetKind: null,
      scanTimer: R() * 0.4,
      lastDamagedBy: null,
      wreckSmokeAcc: R() * 0.2
    };
    world.tanks.push(tank);
    return tank;
  }

  function computeMuzzle(t) {
    // Exact forward kinematics matching fleet-tank rig:
    // root origin at terrain - groundOffsetY (-0.55 -> +0.55 above ground),
    // turretGroup at (0, 0.86, -0.55), barrelGroup at (0, 0.52, 1.50), muzzle at (0, 0, 5.25)
    const p = t.barrelPitch, ty = t.turretYaw;
    const barrelLocalY = 0.52 + 5.25 * Math.sin(p);
    const barrelLocalZ = 1.50 + 5.25 * Math.cos(p);
    const mtX = barrelLocalZ * Math.sin(ty);
    const mtZ = barrelLocalZ * Math.cos(ty);
    const rlX = mtX, rlY = 0.86 + barrelLocalY, rlZ = -0.55 + mtZ;
    return shipLocalToWorld(
      { x: t.x, z: t.z, heave: t.y - (world.tankGroundOffsetY ?? -0.55), heading: t.heading, pitch: t.pitch, roll: t.roll },
      rlX, rlY, rlZ
    );
  }

  function fireTankShell(t, aimX, aimY, aimZ, isPlayer, dispersion = 0) {
    const m = computeMuzzle(t);
    let dx = aimX, dy = aimY, dz = aimZ;
    if (dispersion > 0) {
      dx += (R() - 0.5) * 2 * dispersion;
      dz += (R() - 0.5) * 2 * dispersion;
      dy += (R() - 0.5) * dispersion * 0.5;
    }
    const v0 = isPlayer ? SHELL_V0_PLAYER : SHELL_V0_AI;
    const sol = solveBallisticVelocity(m.x, m.y, m.z, dx, dy, dz, v0, GRAVITY, TANK_MAX_ELEV, TANK_MIN_ELEV);
    world.spawnProjectile({
      kind: 'shell', team: t.team, sourceType: 'tank', sourceId: t.id,
      x: m.x, y: m.y, z: m.z, vx: sol.vx, vy: sol.vy, vz: sol.vz,
      targetX: dx, targetY: dy, targetZ: dz,
      damage: isPlayer ? 68 : 30, splash: isPlayer ? 30 : 14, splashRadius: isPlayer ? 9.5 : 7, maxAge: 14
    });
    t.cooldown = isPlayer ? 1.45 : 4.5 * (0.88 + R() * 0.25);
    t.recoil = 1;
    world.stats.tankShots++;
    world.fx({ type: 'muzzle', x: m.x, y: m.y, z: m.z, vx: sol.vx, vy: sol.vy, vz: sol.vz, team: t.team });
    return true;
  }

  world.spawnProjectile = (p) => {
    world.projectileSeq++;
    const proj = {
      id: `P${world.projectileSeq}`,
      age: 0,
      ...p
    };
    world.projectiles.push(proj);
    return proj;
  };

  function damageTank(t, dmg, meta, depth = 0) {
    if (!t.alive || dmg <= 0) return;
    const appliedDmg = Math.min(Math.max(0, t.hp), dmg);
    t.hp -= dmg;
    if (t.team === 'blue' && meta && meta.sourceType === 'raid') world.stats.blueDamageFromRaids = (world.stats.blueDamageFromRaids || 0) + appliedDmg;
    t.lastDamagedBy = meta;
    if (t.hp <= 0) {
      t.hp = 0;
      t.alive = false;
      t.deathTime = world.time;
      t.speed = 0;
      t.hasOrder = false;
      if (t.team === 'red') {
        world.stats.redLost++;
        world.stats.blueKills = world.stats.redLost;
        if (meta && meta.sourceType === 'air') world.stats.airKills++;
      } else {
        world.stats.blueLost++;
        world.stats.redKills = world.stats.blueLost;
      }
      if (meta && meta.sourceId) {
        const j = world.jets.find((jj) => jj.id === meta.sourceId);
        if (j) j.kills++;
        const srcT = world._tankMap && world._tankMap.get(meta.sourceId);
        if (srcT) srcT.kills++;
      }
      world.fx({ type: 'tankDestroyed', x: t.x, y: t.y + 1.5, z: t.z, power: 1.45, team: t.team });
      const byText = meta && meta.sourceType === 'air' ? '舰载机空袭' : (meta && meta.sourceType === 'structure' ? '岸防火力' : '坦克炮击');
      world.log(`${t.team === 'red' ? '击毁红军坦克' : '蓝军坦克战损'}：${t.code}（${byText}）`, t.team === 'red' ? 'good' : 'bad');
      if (world.playerTankId === t.id) {
        world.playerTankId = null;
        world.fx({ type: 'playerTankDown', id: t.id, x: t.x, y: t.y, z: t.z });
      }
      // Burning ammo cookoff on tank wrecks has tiny secondary puff (already main explosion above)
      void depth;
    }
  }

  function damageStructure(s, dmg, meta, depth = 0) {
    if (!s.alive || dmg <= 0) return;
    const appliedDmg = Math.min(Math.max(0, s.hp), dmg);
    s.hp -= dmg;
    if (s.team === 'blue' && meta && meta.sourceType === 'raid') world.stats.blueDamageFromRaids = (world.stats.blueDamageFromRaids || 0) + appliedDmg;
    s.lastDamagedBy = meta;
    if (s.hp <= 0) {
      s.hp = 0;
      s.alive = false;
      s.deathTime = world.time;
      world.stats.structuresDestroyed++;
      if (s.team === 'red') {
        world.stats.redKillsStructures = (world.stats.redKillsStructures || 0) + 1;
        if (meta && meta.sourceType === 'air') world.stats.airKills++;
      }
      world.fx({ type: 'structureDown', x: s.x, y: s.y + s.h * 0.5, z: s.z, power: s.kind === 'fuel' ? 2.6 : 1.9 });
      world.log(`摧毁${s.team === 'red' ? '红军' : '蓝军'}目标：${s.name}`, s.team === 'red' ? 'good' : 'bad');
      if (s.kind === 'fuel' && depth < 3) {
        // Ammo / fuel secondary cookoff damages nearby tanks (both sides!)
        world.fx({ type: 'explosion', x: s.x, y: s.y + 5, z: s.z, power: 2.8 });
        world.stats.explosions++;
        for (const t of world.tanks) {
          if (!t.alive) continue;
          const d = Math.hypot(t.x - s.x, t.z - s.z);
          if (d < 56) damageTank(t, 84 * (1 - d / 56) + 18, meta, depth + 1);
        }
        for (const o of world.structures) {
          if (!o.alive || o === s) continue;
          const d = Math.hypot(o.x - s.x, o.z - s.z);
          if (d < 32) damageStructure(o, 110 * (1 - d / 32), meta, depth + 1);
        }
      }
    }
  }

  function detonate(p, x, y, z, directTank, directStruct, inWater) {
    world.stats.explosions++;
    if (inWater) {
      world.fx({ type: 'waterPlume', x, y, z, power: p.kind === 'bomb' ? 2.0 : p.kind === 'missile' ? 1.6 : 1.1 });
    } else {
      world.fx({
        type: p.kind === 'shell' ? 'shellBoom' : p.kind === 'bomb' ? 'bombBoom' : 'missileBoom',
        x, y, z,
        power: p.kind === 'bomb' ? 1.75 : p.kind === 'missile' ? 1.4 : 0.95,
        air: p.kind !== 'shell'
      });
    }
    const meta = { team: p.team, sourceType: p.sourceType, sourceId: p.sourceId };
    if ((directTank && directTank.team === 'blue' || directStruct && directStruct.team === 'blue') && p.sourceType === 'raid') {
      world.stats.raidDirectHitsOnBlue = (world.stats.raidDirectHitsOnBlue || 0) + 1;
    }
    if (directTank) damageTank(directTank, p.damage, meta);
    if (directStruct) damageStructure(directStruct, p.kind === 'shell' ? p.damage * 0.85 : p.damage * 1.1, meta);

    const splashR = p.splashRadius || 9;
    for (const t of world.tanks) {
      if (!t.alive || t.team === p.team || t === directTank) continue;
      const d = Math.hypot(t.x - x, t.z - z);
      if (d < splashR && Math.abs(t.y - y) < splashR + 4) {
        damageTank(t, (p.splash || 20) * (1 - d / splashR), meta);
      }
    }
    for (const s of world.structures) {
      if (!s.alive || s.team === p.team || s === directStruct) continue;
      const d = Math.hypot(s.x - x, s.z - z);
      const reach = s.radius + splashR * 0.55;
      if (d < reach) {
        damageStructure(s, (p.splash || 20) * 1.4 * (1 - d / (reach * 1.2)), meta);
      }
    }
  }

  function isJetAirborne(j) {
    return Boolean(j && j.y > 16 && (j.state === 'strike' || j.state === 'egress' || j.state === 'loiter' || j.state === 'player' || j.state === 'return' || j.state === 'raidIngress' || j.state === 'raidEgress'));
  }

  // Central jet damage entry with hard same-team shield: friendly fire NEVER reduces HP and is counted for test auditing
  function damageJet(j, dmg, attackerTeam) {
    if (!j || dmg <= 0 || j.hp <= 0) return 0;
    const jTeam = j.team || 'blue';
    if (attackerTeam && jTeam === attackerTeam) {
      world.stats.friendlyFireJetDamage = (world.stats.friendlyFireJetDamage || 0) + 1;
      return 0;
    }
    const applied = Math.min(Math.max(0, j.hp), dmg);
    j.hp -= dmg;
    return applied;
  }

  function nearestAirborneJetDist(x, y, z, attackerTeam) {
    let best = null, bestD = Infinity;
    for (const j of world.jets) {
      if (!isJetAirborne(j)) continue;
      if (attackerTeam && (j.team || 'blue') === attackerTeam) continue; // only enemy aircraft count
      const d = Math.hypot(j.x - x, j.y - y, j.z - z);
      if (d < bestD) { bestD = d; best = j; }
    }
    return { jet: best, dist: bestD };
  }

  // Every sky airburst explodes at the projectile's own position AND near an enemy aircraft; never hurts friendly planes
  function detonateAirBurstAt(p, x, y, z, kindLabel) {
    const near = nearestAirborneJetDist(x, y, z, p.team);
    const maxReach = p.kind === 'aaShell' ? 42 : 29;
    if (!near.jet || near.dist > maxReach) return false; // never pop a fireball in empty sky

    world.stats.explosions++;
    if (kindLabel === 'sam' && p.team === 'red') world.stats.samAirbursts = (world.stats.samAirbursts || 0) + 1;
    world.fx({ type: 'aaAirburst', x, y, z, team: p.team, power: kindLabel === 'sam' ? 0.9 : 0.5, jetDist: near.dist, kindLabel });

    const blastR = kindLabel === 'sam' ? 26 : 17;
    const baseDmg = kindLabel === 'sam' ? 20 : 4.5;
    let hitAny = false;
    for (const j of world.jets) {
      if (!isJetAirborne(j) || (j.team || 'blue') === p.team) continue; // skip friendly jets entirely
      const d = Math.hypot(j.x - x, j.y - y, j.z - z);
      if (d < blastR) {
        const rawDmg = kindLabel === 'sam' ? 105 * Math.max(0.72, 1 - d / 34) : baseDmg * (1 - d / blastR);
        const applied = damageJet(j, rawDmg, p.team);
        if (applied > 1.2) {
          hitAny = true;
          world.fx({ type: 'jetSparks', x: j.x, y: j.y, z: j.z, team: j.team || 'blue' });
        }
      }
    }
    if (hitAny && kindLabel === 'sam') {
      if (p.team === 'red') {
        world.stats.samHits = (world.stats.samHits || 0) + 1;
        if (!world._lastSamHitLogT || world.time - world._lastSamHitLogT > 9) {
          world._lastSamHitLogT = world.time;
          world.log('红军防空导弹命中/近炸伤蓝军战机（机身冒烟），可优先空袭防空阵地', 'bad');
        }
      } else {
        if (!world._lastBlueSamHitLogT || world.time - world._lastBlueSamHitLogT > 8) {
          world._lastBlueSamHitLogT = world.time;
          world.log('蓝军防空导弹近炸命中红军来袭战机（敌机冒火花/冒烟）！', 'good');
        }
      }
    }
    return true;
  }

  function groundDustSmall(x, y, z) {
    world.fx({ type: 'samGroundDust', x, y, z });
  }

  // Carrier CIWS rounds: blue-only friendly safety, physically destroy incoming RED projectiles or spark RED raider jets
  function stepCiwsProjectile(p, dt) {
    const speed = Math.hypot(p.vx, p.vy, p.vz) || 1;
    const steps = clamp(Math.ceil((speed * dt) / 5), 1, 12);
    const sh = dt / steps;
    for (let k = 0; k < steps; k++) {
      p.x += p.vx * sh;
      p.y += p.vy * sh;
      p.z += p.vz * sh;

      // 1) Intercept incoming enemy projectiles (team === 'red' only, never blue shells/missiles)
      for (const q of world.projectiles) {
        if (q.team !== 'red' || q.intercepted || q === p) continue;
        if (q.kind !== 'shell' && q.kind !== 'bomb' && q.kind !== 'missile' && q.kind !== 'sam' && q.kind !== 'aaShell') continue;
        if (q.kind === 'aaShell') continue; // AA flak over land is not an incoming threat to ships
        const d = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z);
        if (d < 8.5) {
          q.intercepted = true;
          return false;
        }
      }

      // 2) Anti-air gunfire against hostile (team === 'red') raider aircraft
      let bestRj = null, bestD = 8.5;
      for (const j of world.jets) {
        if ((j.team || 'blue') !== 'red' || j.hp <= 0 || !isJetAirborne(j)) continue;
        const d = Math.hypot(j.x - p.x, j.y - p.y, j.z - p.z);
        if (d < bestD) { bestD = d; bestRj = j; }
      }
      if (bestRj) {
        damageJet(bestRj, 16, 'blue');
        world.fx({ type: 'jetSparks', x: bestRj.x, y: bestRj.y, z: bestRj.z, team: 'red' });
        return false;
      }

      if (p.y <= terrainHeight(p.x, p.z) || p.y < -1) return false;
    }
    if (p.age >= (p.maxAge || 1.1)) return false; // silent range burnout, no sky flash
    return true;
  }

  function stepAirDefenseProjectile(p, dt, waves) {
    const speed = Math.hypot(p.vx, p.vy, p.vz) || 1;
    const steps = clamp(Math.ceil((speed * dt) / 6), 1, 12);
    const sh = dt / steps;
    for (let k = 0; k < steps; k++) {
      if (p.kind === 'sam') {
        const tj = p.targetJetId ? world.jets.find((j) => j.id === p.targetJetId && isJetAirborne(j) && (j.team || 'blue') !== p.team) : null;
        if (!tj) return false; // Target gone (landed/recovered): terminate immediately, no wandering smoke trail

        const dxT = tj.x - p.x, dyT = tj.y - p.y, dzT = tj.z - p.z;
        const dT = Math.hypot(dxT, dyT, dzT) || 1;
        // True overshoot / lost intercept: sustained failure to close on target for >= 0.9s (not transient turn geometry)
        const closingRate = (p.vx * dxT + p.vy * dyT + p.vz * dzT) / dT;
        if (closingRate < 15) p.divergeTime = (p.divergeTime || 0) + sh;
        else p.divergeTime = Math.max(0, (p.divergeTime || 0) - sh * 2);
        if (p.age > 0.8 && p.divergeTime > 0.9) return false; // gives up quietly without explosion or trailing smoke

        const leadT = Math.min(0.5, dT / 500);
        const ax = tj.x + (tj.vx || 0) * leadT - p.x;
        const ay = tj.y + (tj.vy || 0) * leadT - p.y;
        const az = tj.z + (tj.vz || 0) * leadT - p.z;
        const al = Math.hypot(ax, ay, az) || 1;
        const curSpd = Math.hypot(p.vx, p.vy, p.vz) || 1;
        // Direction steered in unit-vector space and re-normalized; speed magnitude set independently (no turn-induced slowdown)
        let dvx = p.vx / curSpd + (ax / al - p.vx / curSpd) * Math.min(1, 5.2 * sh);
        let dvy = p.vy / curSpd + (ay / al - p.vy / curSpd) * Math.min(1, 5.2 * sh);
        let dvz = p.vz / curSpd + (az / al - p.vz / curSpd) * Math.min(1, 5.2 * sh);
        const dl = Math.hypot(dvx, dvy, dvz) || 1;
        const spd = Math.min(245, curSpd + 135 * sh);
        p.vx = (dvx / dl) * spd;
        p.vy = (dvy / dl) * spd;
        p.vz = (dvz / dl) * spd;

        // Continuous motor smoke until near terminal so smoke arc always terminates at missile itself
        p.smokeAcc = (p.smokeAcc || 0) + sh;
        if (p.smokeAcc > 0.016) {
          p.smokeAcc = 0;
          world.fx({ type: 'missileTrail', x: p.x, y: p.y, z: p.z, sam: true, team: p.team });
        }
      } else {
        // Time-unfused AA flak shell: pure ballistic flight on visible tracer
        p.vy -= GRAVITY * sh;
      }

      p.x += p.vx * sh;
      p.y += p.vy * sh;
      p.z += p.vz * sh;

      // Proximity fuse near a real flying aircraft
      const near = nearestAirborneJetDist(p.x, p.y, p.z, p.team);
      const proxR = p.kind === 'sam' ? 26 : 15;
      if (near.jet && near.dist < proxR) {
        detonateAirBurstAt(p, p.x, p.y, p.z, p.kind === 'sam' ? 'sam' : 'flak');
        return false;
      }

      if (p.kind === 'aaShell') {
        // Closest-approach airburst for anti-air flak: bursts only while near the real target aircraft
        if (p.targetJetId) {
          const tj = world.jets.find((j) => j.id === p.targetJetId && isJetAirborne(j) && (j.team || 'blue') !== p.team);
          if (!tj) return false; // target gone -> shell disappears without popping random sky fireballs
          const td = Math.hypot(tj.x - p.x, tj.y - p.y, tj.z - p.z);
          if (p.prevJetDist !== undefined && td > p.prevJetDist + 0.4 && p.age > 0.25) {
            // Passed closest approach to target jet: burst only if still near a real aircraft, else vanish quietly
            detonateAirBurstAt(p, p.x, p.y, p.z, 'flak');
            return false;
          }
          p.prevJetDist = td;
        } else {
          return false;
        }
      }

      // Physical ground / water impacts (small dust/splash, never an unexplained sky fireball)
      const th = terrainHeight(p.x, p.z);
      if (p.y <= th) {
        groundDustSmall(p.x, th + 0.5, p.z);
        return false;
      }
      if (th < 0.5) {
        const wy = waves.length ? fastWaterHeightAt(p.x, p.z, world.waveTime, waves) : 0;
        if (p.y <= wy) {
          world.fx({ type: 'waterPlume', x: p.x, y: wy, z: p.z, power: 0.4 });
          return false;
        }
      }
    }
    if (p.age >= (p.maxAge || 9)) return false; // max range / motor burnout -> dissipates with smoke trail, no fireball
    return true;
  }

  function stepProjectiles(dt, env) {
    const waves = env.waves || [];
    const keep = [];
    for (const p of world.projectiles) {
      if (p.intercepted) {
        world.stats.interceptedProjectiles = (world.stats.interceptedProjectiles || 0) + 1;
        world.fx({ type: 'interceptPuff', x: p.x, y: p.y, z: p.z, team: p.team, kind: p.kind });
        continue;
      }
      p.age += dt;
      if (p.kind === 'ciws') {
        if (stepCiwsProjectile(p, dt)) keep.push(p);
        continue;
      }
      if (p.kind === 'sam' || p.kind === 'aaShell') {
        if (stepAirDefenseProjectile(p, dt, waves)) keep.push(p);
        continue;
      }
      let exploded = false;
      const speed = Math.hypot(p.vx, p.vy, p.vz) || 1;
      const steps = clamp(Math.ceil((speed * dt) / 6), 1, 12);
      const sh = dt / steps;
      let hitTank = null, hitStruct = null, inWater = false;
      for (let k = 0; k < steps && !exploded; k++) {
        if (p.kind === 'shell') {
          p.vy -= GRAVITY * sh;
        } else if (p.kind === 'bomb') {
          p.vy = Math.max(-68, p.vy - GRAVITY * sh); // gravity with terminal velocity
          const drag = Math.exp(-0.48 * sh); // aerodynamic horizontal drag slows forward carry
          p.vx *= drag; p.vz *= drag;
          if (p.glide) {
            // Time-to-go proportional impact guidance: decelerate horizontal speed as bomb nears target ground point
            const dropH = Math.max(1, p.y - (p.targetY || 0));
            const tRem = clamp(Math.sqrt(2 * dropH / GRAVITY), 0.35, 10);
            const reqVx = (p.targetX - p.x) / tRem;
            const reqVz = (p.targetZ - p.z) / tRem;
            const blend = Math.min(1, sh * 2.4);
            p.vx += (reqVx - p.vx) * blend;
            p.vz += (reqVz - p.vz) * blend;
          }
        } else if (p.kind === 'missile') {
          if (p.targetKey) {
            const info = world.getTargetInfo(p.targetKey);
            if (info && info.alive) {
              p.targetX = info.x; p.targetY = info.y; p.targetZ = info.z;
            }
          }
          // Proportional guidance steering velocity vector toward target with gravity compensation
          const dx = p.targetX - p.x, dy = (p.targetY + 0.6) - p.y, dz = p.targetZ - p.z;
          const d = Math.hypot(dx, dy, dz) || 1;
          const curSpd = Math.hypot(p.vx, p.vy, p.vz) || 1;
          const accelSpeed = Math.min(285, curSpd + 125 * sh);
          const turnRate = 3.2 * sh;
          const desVx = (dx / d) * accelSpeed, desVy = (dy / d) * accelSpeed, desVz = (dz / d) * accelSpeed;
          const bl = Math.min(1, turnRate * 2.6);
          p.vx += (desVx - p.vx) * bl;
          p.vy += (desVy - p.vy) * bl;
          p.vz += (desVz - p.vz) * bl;
          p.smokeAcc = (p.smokeAcc || 0) + sh;
          if (p.smokeAcc > 0.03) {
            p.smokeAcc = 0;
            world.fx({ type: 'missileTrail', x: p.x, y: p.y, z: p.z });
          }
        }

        const px = p.x, py = p.y, pz = p.z;
        p.x += p.vx * sh;
        p.y += p.vy * sh;
        p.z += p.vz * sh;

        // Segment-midpoint collision check (both endpoints + midpoint to catch fast crossings)
        for (const f of [0.5, 1.0]) {
          const qx = px + (p.x - px) * f, qy = py + (p.y - py) * f, qz = pz + (p.z - pz) * f;
          const hitR = p.kind === 'shell' ? 4.5 : p.kind === 'missile' ? 7.8 : 6.8;
          for (const t of world.tanks) {
            if (!t.alive || t.team === p.team) continue;
            const dx = t.x - qx, dz = t.z - qz;
            if (dx * dx + dz * dz < hitR * hitR && qy >= t.y - 1.4 && qy <= t.y + 4.8) {
              hitTank = t; exploded = true; break;
            }
          }
          if (exploded) break;
          for (const s of world.structures) {
            if (!s.alive || s.team === p.team) continue;
            if (Math.abs(qx - s.x) < s.w * 0.5 + 2.2 && Math.abs(qz - s.z) < s.d * 0.5 + 2.2 && qy <= s.y + s.h + 1.2 && qy >= s.y - 2.5) {
              hitStruct = s; exploded = true; break;
            }
          }
          if (exploded) break;
          const th = terrainHeight(qx, qz);
          if (qy <= th) {
            p.x = qx; p.y = th + 0.1; p.z = qz;
            exploded = true;
            break;
          }
          if (th < 0.5) {
            const wy = waves.length ? fastWaterHeightAt(qx, qz, world.waveTime, waves) : 0;
            if (qy <= wy) {
              p.x = qx; p.y = wy; p.z = qz;
              inWater = true; exploded = true;
              break;
            }
          }
        }
      }
      if (exploded || p.age >= (p.maxAge || 20)) {
        detonate(p, p.x, p.y, p.z, hitTank, hitStruct, inWater);
        continue;
      }
      keep.push(p);
    }
    world.projectiles = keep;
  }

  function isStructureBlocked(x, z, pad = 3.5) {
    for (const s of world.structures) {
      if (!s.alive) continue;
      if (Math.abs(x - s.x) < s.w * 0.5 + pad && Math.abs(z - s.z) < s.d * 0.5 + pad) return true;
    }
    return false;
  }

  function tankPosPassable(x, z, ignoreSepForId = null) {
    if (terrainHeight(x, z) < 1.25) return false;
    if (slopeAt(x, z) > 0.56) return false;
    if (x < -1080 || x > 200 || z < -1180 || z > 1180) return false;
    if (isStructureBlocked(x, z, 3.8)) return false;
    void ignoreSepForId;
    return true;
  }

  function moveTankWithSlide(t, nx, nz) {
    if (tankPosPassable(nx, nz)) { t.x = nx; t.z = nz; return; }
    if (tankPosPassable(nx, t.z)) { t.x = nx; return; }
    if (tankPosPassable(t.x, nz)) { t.z = nz; return; }
    t.speed *= 0.7;
  }

  function steerAroundObstacles(t, goalX, goalZ) {
    let dx = goalX - t.x, dz = goalZ - t.z;
    const d = Math.hypot(dx, dz) || 1;
    // Repulsion from nearby friendly/enemy tanks and buildings
    let rx = 0, rz = 0;
    for (const o of world.tanks) {
      if (!o.alive || o === t) continue;
      const ox = t.x - o.x, oz = t.z - o.z;
      const od2 = ox * ox + oz * oz;
      if (od2 < 20 * 20 && od2 > 0.01) {
        const od = Math.sqrt(od2);
        const push = (20 - od) / 20;
        rx += (ox / od) * push * 28;
        rz += (oz / od) * push * 28;
      }
    }
    for (const s of world.structures) {
      if (!s.alive) continue;
      const ox = t.x - s.x, oz = t.z - s.z;
      const reach = s.radius + 24;
      const od2 = ox * ox + oz * oz;
      if (od2 < reach * reach && od2 > 1) {
        const od = Math.sqrt(od2);
        const push = (reach - od) / reach;
        rx += (ox / od) * push * 45;
        rz += (oz / od) * push * 45;
      }
    }
    let dirX = dx / d + rx / Math.max(30, d), dirZ = dz / d + rz / Math.max(30, d);
    // Check forward probe 16m
    const baseH = Math.atan2(dirX, dirZ);
    const offs = [0, 0.35, -0.35, 0.7, -0.7, 1.1, -1.1, 1.6, -1.6];
    for (const off of offs) {
      const h = baseH + off;
      const px = t.x + Math.sin(h) * 17, pz = t.z + Math.cos(h) * 17;
      if (terrainHeight(px, pz) > 1.4 && !isStructureBlocked(px, pz, 3.5)) {
        return h;
      }
    }
    return t.heading;
  }

  function findTankTarget(t) {
    let best = null, bestD = 1e9;
    for (const o of world.tanks) {
      if (!o.alive || o.team === t.team) continue;
      const d = Math.hypot(o.x - t.x, o.z - t.z);
      if (d < bestD && d < 1050) { bestD = d; best = { kind: 'tank', ref: o, key: `tank:${o.id}`, x: o.x, y: o.y + 1.4, z: o.z, dist: d }; }
    }
    if (best && best.dist < 860) return best;
    // Structures as secondary targets within range (bunkers, AA, depots)
    let bestS = null, bestSD = 1e9;
    for (const s of world.structures) {
      if (!s.alive || s.team === t.team) continue;
      const maxD = t.team === 'red' ? 820 : 720;
      const d = Math.hypot(s.x - t.x, s.z - t.z);
      if (d < bestSD && d < maxD) { bestSD = d; bestS = { kind: 'structure', ref: s, key: `structure:${s.id}`, x: s.x, y: s.y + s.h * 0.45, z: s.z, dist: d }; }
    }
    return best || bestS;
  }

  function stepTanks(dt, env) {
    void env;
    const aiBattle = world.params.aiBattle !== false;
    for (const t of world.tanks) {
      if (!t.alive) continue;
      t.cooldown = Math.max(0, t.cooldown - dt);
      t.recoil *= Math.exp(-dt * 7.5);
      const prevX = t.x, prevZ = t.z;

      if (t.mode === 'player' && world.playerTankId === t.id) {
        const inp = world.tankInput || {};
        const thr = clamp(inp.throttle || 0, -1, 1);
        const steer = clamp(inp.steer || 0, -1, 1);
        const targetSpd = thr >= 0 ? thr * 16 : thr * 8;
        t.speed += clamp(targetSpd - t.speed, -20 * dt, 13 * dt);
        const turnRate = 1.1 * (1 - 0.32 * Math.min(1, Math.abs(t.speed) / 16));
        t.heading = wrapAngle(t.heading + steer * turnRate * dt);
        const nx = t.x + Math.sin(t.heading) * t.speed * dt;
        const nz = t.z + Math.cos(t.heading) * t.speed * dt;
        moveTankWithSlide(t, nx, nz);

        // Turret aim: pure open-loop from FIXED hull turret pivot (never moving muzzle), with point-blank hold & mechanical limit stop
        let aimPt = inp.aimPoint || null;
        if (!aimPt && world.tankAutoAim) {
          const tgt = findTankTarget(t);
          if (tgt) aimPt = { x: tgt.x, y: tgt.y, z: tgt.z };
        }
        world.tankAimLimit = '';
        if (aimPt) {
          const dxT = aimPt.x - t.x, dzT = aimPt.z - t.z;
          const distRing = Math.hypot(dxT, dzT);
          if (distRing < 8) {
            // Point-blank deadzone: do not swing turret, smoothly settle barrel at minimum depression limit
            const bpT = TANK_MIN_ELEV;
            t.barrelPitch += clamp(bpT - t.barrelPitch, -1.3 * dt, 1.3 * dt);
            world.tankAimLimit = '目标过近（8m 内直射死角），炮管停在最小俯角限位';
          } else {
            const wtH = Math.atan2(dxT, dzT); // bearing from fixed hull turret center — independent of turret/barrel angles
            const sol = solveBallisticVelocity(t.x, t.y + 2.0, t.z, aimPt.x, aimPt.y, aimPt.z, SHELL_V0_PLAYER, GRAVITY, 1.1, -0.9);
            const rawElev = sol.elevRad;
            const bpT = clamp(rawElev, TANK_MIN_ELEV, TANK_MAX_ELEV);
            const ty = wrapAngle(wtH - t.heading);
            t.turretYaw = wrapAngle(t.turretYaw + clamp(wrapAngle(ty - t.turretYaw), -2.0 * dt, 2.0 * dt));
            t.barrelPitch += clamp(bpT - t.barrelPitch, -1.3 * dt, 1.3 * dt);
            if (rawElev < TANK_MIN_ELEV - 1e-3) world.tankAimLimit = '目标低于最小俯角（-5.7°），炮管停在限位角（可移动车位）';
            else if (rawElev > TANK_MAX_ELEV + 1e-3) world.tankAimLimit = '目标超出直射仰角/射程，炮管停在限位角';
          }
        } else if (inp.turretWorldHeading !== null && inp.turretWorldHeading !== undefined) {
          const ty = wrapAngle(inp.turretWorldHeading - t.heading);
          t.turretYaw = wrapAngle(t.turretYaw + clamp(wrapAngle(ty - t.turretYaw), -2.0 * dt, 2.0 * dt));
          t.barrelPitch += clamp(clamp(inp.barrelPitch ?? 0.04, TANK_MIN_ELEV, TANK_MAX_ELEV) - t.barrelPitch, -1.2 * dt, 1.2 * dt);
        }
        if ((inp.firing || world.tankFireOnce) && t.cooldown <= 0) {
          const targetAim = aimPt || {
            x: t.x + Math.sin(t.heading + t.turretYaw) * 400,
            y: t.y + 10,
            z: t.z + Math.cos(t.heading + t.turretYaw) * 400
          };
          fireTankShell(t, targetAim.x, targetAim.y, targetAim.z, true, 0);
          world.tankFireOnce = false;
        }
      } else {
        // AI & move-order modes
        let moveGoalX = t.x, moveGoalZ = t.z, wantMove = false, desSpd = 0;

        if (t.mode === 'order' || t.hasOrder) {
          const od = Math.hypot(t.orderX - t.x, t.orderZ - t.z);
          if (od < 12) {
            t.hasOrder = false;
            if (t.mode !== 'player') t.mode = 'ai';
            t.speed *= 0.5;
          } else {
            moveGoalX = t.orderX; moveGoalZ = t.orderZ;
            wantMove = true;
            desSpd = clamp(od * 0.45, 4, 13.5);
          }
        }

        // Target scan (staggered)
        t.scanTimer -= dt;
        if (t.scanTimer <= 0 || (t.targetKey && !world.getTargetInfo(t.targetKey)?.alive)) {
          t.scanTimer = 0.4 + R() * 0.25;
          t.curTarget = aiBattle ? findTankTarget(t) : null;
        }
        if (!aiBattle) t.curTarget = null;

        if (!wantMove && aiBattle) {
          if (t.team === 'red') {
            // Red offensive: push toward valley, then hunt blue armor, then blue base
            const valleyD = Math.hypot(t.x - (-350), t.z - (-20));
            if (t.curTarget && t.curTarget.kind === 'tank') {
              if (t.curTarget.dist > 340) { moveGoalX = t.curTarget.x; moveGoalZ = t.curTarget.z; wantMove = true; desSpd = 11.5; }
            } else if (valleyD > 130) {
              moveGoalX = -350 + Math.sin(t.guardZ * 0.05) * 55; moveGoalZ = -20 + Math.cos(t.guardX * 0.05) * 45;
              wantMove = true; desSpd = 10.5;
            } else if (t.curTarget) {
              if (t.curTarget.dist > 300) { moveGoalX = t.curTarget.x; moveGoalZ = t.curTarget.z; wantMove = true; desSpd = 9; }
            } else {
              // Advance on blue base when no enemy armor left
              const dx = -445 - t.x, dz = 265 - t.z, dd = Math.hypot(dx, dz);
              if (dd > 260) { moveGoalX = -445; moveGoalZ = 265; wantMove = true; desSpd = 11; }
            }
          } else {
            // Blue defensive counterattack within leash of guard anchor
            const leashR = 250;
            if (t.curTarget && t.curTarget.kind === 'tank' && t.curTarget.dist > 410) {
              const gx = t.x + (t.curTarget.x - t.x) * 0.5, gz = t.z + (t.curTarget.z - t.z) * 0.5;
              const gd = Math.hypot(gx - t.guardX, gz - t.guardZ);
              if (gd < leashR) { moveGoalX = gx; moveGoalZ = gz; wantMove = true; desSpd = 9.5; }
            } else if (!t.curTarget) {
              // Advance guard toward frontline between blue base and valley
              const postX = clamp(t.guardX * 0.6 + (-345) * 0.4, -460, -290);
              const postZ = clamp(t.guardZ * 0.55 + (-40) * 0.45, -90, 270);
              if (Math.hypot(t.x - postX, t.z - postZ) > 30) { moveGoalX = postX; moveGoalZ = postZ; wantMove = true; desSpd = 7.5; }
            }
          }
        }

        if (wantMove && desSpd > 0.3) {
          if (t.mode !== 'player') {
            // Keep AI frontlines fighting over the contested plain rather than marching into rear bases on their own
            if (t.team === 'red' && moveGoalZ > 80) moveGoalZ = 80;
            if (t.team === 'blue' && moveGoalZ < -95) moveGoalZ = -95;
          }
          const desH = steerAroundObstacles(t, moveGoalX, moveGoalZ);
          const hErr = wrapAngle(desH - t.heading);
          const tr = clamp(hErr, -0.85 * dt, 0.85 * dt);
          t.heading = wrapAngle(t.heading + tr);
          const alignFactor = Math.max(0.2, Math.cos(hErr));
          t.speed += clamp(desSpd * alignFactor - t.speed, -14 * dt, 10 * dt);
          const nx = t.x + Math.sin(t.heading) * t.speed * dt;
          const nz = t.z + Math.cos(t.heading) * t.speed * dt;
          moveTankWithSlide(t, nx, nz);
        } else {
          t.speed *= Math.exp(-dt * 3.2);
          if (Math.abs(t.speed) > 0.05) {
            const nx = t.x + Math.sin(t.heading) * t.speed * dt;
            const nz = t.z + Math.cos(t.heading) * t.speed * dt;
            moveTankWithSlide(t, nx, nz);
          } else t.speed = 0;
        }

        // Turret tracking & AI fire
        const tgt = t.curTarget;
        if (tgt) {
          const info = world.getTargetInfo(tgt.key);
          if (info && info.alive) {
            const m = computeMuzzle(t);
            const dH = Math.hypot(info.x - m.x, info.z - m.z);
            const leadT = dH / SHELL_V0_AI;
            const leadX = info.x + (info.ref.vx || 0) * leadT * 0.7;
            const leadZ = info.z + (info.ref.vz || 0) * leadT * 0.7;
            const sol = solveBallisticVelocity(m.x, m.y, m.z, leadX, info.y, leadZ, SHELL_V0_AI, GRAVITY, TANK_MAX_ELEV, TANK_MIN_ELEV);
            const wtH = Math.atan2(sol.vx, sol.vz);
            const desTY = wrapAngle(wtH - t.heading);
            t.turretYaw = wrapAngle(t.turretYaw + clamp(wrapAngle(desTY - t.turretYaw), -1.05 * dt, 1.05 * dt));
            const bpT = clamp(Math.atan2(sol.vy, Math.hypot(sol.vx, sol.vz)), TANK_MIN_ELEV, TANK_MAX_ELEV);
            t.barrelPitch += clamp(bpT - t.barrelPitch, -0.85 * dt, 0.85 * dt);
            if (aiBattle && t.cooldown <= 0 && info.alive && t.curTarget.dist < AI_RANGE) {
              const aimErr = Math.abs(wrapAngle(desTY - t.turretYaw));
              const pitchErr = Math.abs(t.barrelPitch - bpT);
              if (aimErr < 0.12 && pitchErr < 0.08) {
                fireTankShell(t, info.x, info.y - 0.4, info.z, false, 15 + t.curTarget.dist * 0.02);
              }
            }
          }
        } else {
          // Idle scan turret toward front threat direction
          const baseRel = t.team === 'red' ? 0 : 0;
          t.turretYaw = wrapAngle(t.turretYaw + clamp(wrapAngle(baseRel - t.turretYaw), -0.4 * dt, 0.4 * dt));
          t.barrelPitch += (0.03 - t.barrelPitch) * Math.min(1, dt * 1.5);
        }
      }

      // Soft separation from overlapping neighbors (never push into water)
      for (const o of world.tanks) {
        if (!o.alive || o === t) continue;
        const dx = t.x - o.x, dz = t.z - o.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < 10.5 * 10.5 && d2 > 1e-4) {
          const d = Math.sqrt(d2);
          const push = (10.5 - d) * 0.5;
          const px = t.x + (dx / d) * push, pz = t.z + (dz / d) * push;
          if (terrainHeight(px, pz) > 1.3 && !isStructureBlocked(px, pz, 3)) { t.x = px; t.z = pz; }
        }
      }

      // Terrain conform pitch/roll
      t.y = terrainHeight(t.x, t.z);
      const fx = Math.sin(t.heading), fz = Math.cos(t.heading);
      const px = Math.cos(t.heading), pz = -Math.sin(t.heading); // local +X port direction
      const L = 3.4, W = 1.75;
      const hFL = terrainHeight(t.x + fx * L + px * W, t.z + fz * L + pz * W);
      const hFR = terrainHeight(t.x + fx * L - px * W, t.z + fz * L - pz * W);
      const hRL = terrainHeight(t.x - fx * L + px * W, t.z - fz * L + pz * W);
      const hRR = terrainHeight(t.x - fx * L - px * W, t.z - fz * L - pz * W);
      const pitchT = Math.atan2((hFL + hFR) * 0.5 - (hRL + hRR) * 0.5, 2 * L);
      const rollT = Math.atan2((hFL + hRL) * 0.5 - (hFR + hRR) * 0.5, 2 * W);
      t.pitch += (pitchT - t.pitch) * Math.min(1, dt * 9);
      t.roll += (rollT - t.roll) * Math.min(1, dt * 9);
      t.barrelPitch = clamp(t.barrelPitch, TANK_MIN_ELEV - 0.02, TANK_MAX_ELEV + 0.02);
      t.vx = (t.x - prevX) / Math.max(1e-4, dt);
      t.vz = (t.z - prevZ) / Math.max(1e-4, dt);
    }
  }

  function stepAirDefense(dt) {
    for (const s of world.structures) {
      if (!s.alive || (s.kind !== 'aa' && s.kind !== 'bunker')) continue;

      if (s.kind === 'bunker') {
        if (world.params.aiBattle === false) continue;
        s.gunTimer = (s.gunTimer ?? R() * 6) - dt;
        if (s.gunTimer <= 0) {
          s.gunTimer = 7.5 + R() * 3;
          let target = null, bestD = 720;
          for (const t of world.tanks) {
            if (!t.alive || t.team !== 'blue') continue;
            const d = Math.hypot(t.x - s.x, t.z - s.z);
            if (d < bestD) { bestD = d; target = { x: t.x, y: t.y + 0.5, z: t.z }; }
          }
          if (!target && world.carriers.length && R() < 0.45) {
            const c = world.carriers[Math.floor(R() * world.carriers.length)];
            if (Math.hypot(c.x - s.x, c.z - s.z) < 2300) {
              const ang = R() * Math.PI * 2, rr = 60 + R() * 70;
              target = { x: c.x + Math.cos(ang) * rr, y: 0, z: c.z + Math.sin(ang) * rr, water: true };
            }
          }
          if (target) {
            const sol = solveBallisticVelocity(s.x, s.y + s.h, s.z, target.x, target.y, target.z, 210);
            world.spawnProjectile({
              kind: 'shell', team: 'red', sourceType: 'structure', sourceId: s.id,
              x: s.x, y: s.y + s.h + 0.5, z: s.z,
              vx: sol.vx, vy: sol.vy, vz: sol.vz,
              targetX: target.x, targetY: target.y, targetZ: target.z,
              damage: target.water ? 0 : 28, splash: target.water ? 0 : 14, splashRadius: 8, maxAge: 30
            });
            world.fx({ type: 'muzzle', x: s.x, y: s.y + s.h, z: s.z, vx: sol.vx, vy: sol.vy, vz: sol.vz, team: 'red' });
          }
        }
        // Shore batteries periodically lob harassment salvos toward blue fleet (CIWS intercepts them over the sea)
        s.shipGunTimer = (s.shipGunTimer ?? (3 + R() * 8)) - dt;
        if (s.shipGunTimer <= 0) {
          s.shipGunTimer = 14 + R() * 5;
          let bestC = null, bestCD = 2300;
          for (const c of world.carriers) {
            const d = Math.hypot(c.x - s.x, c.z - s.z);
            if (d < bestCD) { bestCD = d; bestC = c; }
          }
          if (bestC) {
            for (let b = 0; b < 3; b++) {
              const ang = R() * Math.PI * 2, rr = 25 + R() * 65;
              const tx = bestC.x + Math.cos(ang) * rr, tz = bestC.z + Math.sin(ang) * rr;
              const sol = solveBallisticVelocity(s.x, s.y + s.h, s.z, tx, 0, tz, 210);
              world.spawnProjectile({
                kind: 'shell', team: 'red', sourceType: 'structure', sourceId: s.id,
                x: s.x, y: s.y + s.h + 0.5, z: s.z,
                vx: sol.vx, vy: sol.vy, vz: sol.vz,
                targetX: tx, targetY: 0, targetZ: tz,
                damage: 0, splash: 0, splashRadius: 4, maxAge: 30
              });
              world.stats.redShoreShellsFired = (world.stats.redShoreShellsFired || 0) + 1;
            }
            world.fx({ type: 'muzzle', x: s.x, y: s.y + s.h, z: s.z, vx: 0, vy: 20, vz: 0, team: 'red' });
          }
        }
      } else if (s.team === 'blue') {
        // Blue land SAM battery: engages ONLY red aircraft (never blue planes)
        if (world.params.blueAirDefense === false) { s.aaTimer = 0.5; continue; }
        s.aaTimer = (s.aaTimer ?? (0.8 + RA() * 1.2)) - dt;
        if (s.aaTimer > 0) continue;
        const flying = world.jets
          .filter((j) => j.team === 'red' && isJetAirborne(j) && j.y >= 25 && j.y <= 620 && Math.hypot(j.x - s.x, j.z - s.z) < 920)
          .sort((a, b) => Math.hypot(a.x - (a.missionTargetX ?? a.x), a.z - (a.missionTargetZ ?? a.z)) - Math.hypot(b.x - (b.missionTargetX ?? b.x), b.z - (b.missionTargetZ ?? b.z)));
        if (!flying.length) { s.aaTimer = 0.4; continue; }
        s.aaTimer = 4.4 + RA() * 0.8;
        const activeSams = world.projectiles.filter((pr) => pr.kind === 'sam' && pr.sourceId === s.id).length;
        if (activeSams < 4) {
          // Ripple-fire 2 missiles at up to 2 distinct priority targets for high kill probability inside engagement window
          const salvo = activeSams <= 1 ? 2 : 1;
          for (let m = 0; m < salvo; m++) {
            const j = flying[Math.min(flying.length - 1, m)];
            const lx = s.x, ly = s.y + 7.6, lz = s.z;
            const d = Math.hypot(j.x - lx, j.y - ly, j.z - lz) || 1;
            const dirX = (j.x - lx) / d, dirY = (j.y - ly) / d, dirZ = (j.z - lz) / d;
            world.spawnProjectile({
              kind: 'sam', team: 'blue', sourceType: 'blueSam', sourceId: s.id,
              targetJetId: j.id,
              x: lx, y: ly, z: lz,
              vx: dirX * 76, vy: dirY * 76 + 14, vz: dirZ * 76,
              damage: 24, maxAge: 6.0
            });
            world.stats.blueSamLaunched = (world.stats.blueSamLaunched || 0) + 1;
            world.fx({ type: 'muzzle', x: lx, y: ly, z: lz, vx: dirX * 60, vy: 30, vz: dirZ * 60, team: 'blue' });
          }
          for (let k = 0; k < 3; k++) {
            world.fx({ type: 'missileTrail', x: s.x, y: s.y + 8 + k * 1.2, z: s.z, sam: true, team: 'blue' });
          }
        }
      } else {
        // Red AA: engages ONLY blue aircraft over land/shoreline, never red raiders
        if (world.params.aiBattle === false) continue;
        const isSam = s.name.includes('导弹');
        s.aaTimer = (s.aaTimer ?? (2 + R() * 2.5)) - dt;
        if (s.aaTimer > 0) continue;
        const maxHoriz = isSam ? 680 : 540;
        const minY = isSam ? 55 : 45, maxY = isSam ? 480 : 380;
        const shoreMargin = isSam ? 50 : 30;
        const flying = world.jets
          .filter((j) =>
            (j.team || 'blue') === 'blue' && isJetAirborne(j) &&
            j.y >= minY && j.y <= maxY &&
            j.x < coastLineX(j.z) + shoreMargin &&
            Math.hypot(j.x - s.x, j.z - s.z) < maxHoriz
          )
          .sort((a, b) => Math.hypot(a.x - s.x, a.z - s.z) - Math.hypot(b.x - s.x, b.z - s.z));

        if (!flying.length) {
          s.aaTimer = 0.5;
        } else if (isSam) {
          s.aaTimer = 7.5 + R() * 1.5;
          const activeSams = world.projectiles.filter((pr) => pr.kind === 'sam' && pr.sourceId === s.id).length;
          if (activeSams < 2) {
            const j = flying[0];
            const lx = s.x, ly = s.y + 7.6, lz = s.z;
            const d = Math.hypot(j.x - lx, j.y - ly, j.z - lz) || 1;
            const dirX = (j.x - lx) / d, dirY = (j.y - ly) / d, dirZ = (j.z - lz) / d;
            world.spawnProjectile({
              kind: 'sam', team: 'red', sourceType: 'sam', sourceId: s.id,
              targetJetId: j.id,
              x: lx, y: ly, z: lz,
              vx: dirX * 68, vy: dirY * 68 + 12, vz: dirZ * 68,
              damage: 20, maxAge: 4.2
            });
            world.stats.samLaunched = (world.stats.samLaunched || 0) + 1;
            world.fx({ type: 'muzzle', x: lx, y: ly, z: lz, vx: dirX * 60, vy: 30, vz: dirZ * 60, team: 'red' });
            for (let k = 0; k < 4; k++) {
              world.fx({ type: 'missileTrail', x: lx + (R() - 0.5) * 2, y: ly + k * 1.2, z: lz + (R() - 0.5) * 2, sam: true, team: 'red' });
            }
          }
        } else {
          s.aaTimer = 3.2 + R() * 0.8;
          for (let b = 0; b < 2; b++) {
            const j = flying[Math.min(flying.length - 1, b % flying.length)];
            const lx = s.x, ly = s.y + 5.5, lz = s.z;
            const v0 = 290;
            let tof = Math.hypot(j.x - lx, j.z - lz) / v0;
            for (let it = 0; it < 3; it++) {
              const ax = j.x + (j.vx || 0) * tof + (R() - 0.5) * 24;
              const ay = j.y + (j.vy || 0) * tof + (R() - 0.5) * 18;
              const az = j.z + (j.vz || 0) * tof + (R() - 0.5) * 24;
              const sol = solveBallisticVelocity(lx, ly, lz, ax, ay, az, v0);
              if (it === 2) {
                const shell = world.spawnProjectile({
                  kind: 'aaShell', team: 'red', sourceType: 'flak', sourceId: s.id,
                  targetJetId: j.id,
                  x: lx, y: ly, z: lz, vx: sol.vx, vy: sol.vy, vz: sol.vz,
                  maxAge: Math.max(4, tof * 1.25 + 1.2)
                });
                shell.prevJetDist = Math.hypot(j.x - lx, j.y - ly, j.z - lz);
                world.fx({ type: 'muzzle', x: lx, y: ly, z: lz, vx: sol.vx, vy: sol.vy, vz: sol.vz, team: 'red' });
              }
              tof = Math.hypot(ax - lx, ay - ly, az - lz) / v0;
            }
          }
        }
      }
    }
  }

  // Carrier Phalanx CIWS: blue-white tracers physically intercept incoming RED shells/bombs and shoot at RED raiders near fleet
  function stepBlueCiws(dt) {
    if (world.params.blueAirDefense === false) return;
    const mounts = [[-35, 50], [34, 92]];
    for (const c of world.carriers) {
      c.ciwsCd = Math.max(0, (c.ciwsCd || 0) - dt);
      if (c.ciwsCd > 0) continue;
      // Find nearest incoming red projectile or red raider within engagement envelope of any mount
      let bestTarget = null, bestD = Infinity, bestKind = null, bestMuzzle = null;
      for (const mIdx of [0, 1]) {
        const m = mounts[mIdx];
        const mw = shipLocalToWorld(c, m[0], 23.8, m[1]);
        for (const q of world.projectiles) {
          if (q.team !== 'red' || q.intercepted) continue;
          if (q.kind !== 'shell' && q.kind !== 'bomb' && q.kind !== 'missile' && q.kind !== 'sam') continue;
          if (q.y < 1.5) continue;
          const d = Math.hypot(q.x - mw.x, q.y - mw.y, q.z - mw.z);
          if (d < 470 && d < bestD) { bestD = d; bestTarget = q; bestKind = 'proj'; bestMuzzle = { ...mw, mIdx }; }
        }
        for (const j of world.jets) {
          if ((j.team || 'blue') !== 'red' || j.hp <= 0 || !isJetAirborne(j)) continue;
          const d = Math.hypot(j.x - mw.x, j.y - mw.y, j.z - mw.z);
          if (d < 560 && d < bestD) { bestD = d; bestTarget = j; bestKind = 'jet'; bestMuzzle = { ...mw, mIdx }; }
        }
      }
      if (!bestTarget || !bestMuzzle) continue;
      c.ciwsCd = 0.24;
      const tof = bestD / 440;
      let ax, ay, az;
      if (bestKind === 'proj') {
        ax = bestTarget.x + bestTarget.vx * tof - bestMuzzle.x;
        ay = bestTarget.y + bestTarget.vy * tof - bestMuzzle.y;
        az = bestTarget.z + bestTarget.vz * tof - bestMuzzle.z;
      } else {
        ax = bestTarget.x + (bestTarget.vx || 0) * tof - bestMuzzle.x;
        ay = bestTarget.y + (bestTarget.vy || 0) * tof - bestMuzzle.y;
        az = bestTarget.z + (bestTarget.vz || 0) * tof - bestMuzzle.z;
      }
      for (let b = 0; b < 3; b++) {
        const spread = 0.018;
        let ux = ax + (RA() - 0.5) * bestD * spread;
        let uy = ay + (RA() - 0.5) * bestD * spread;
        let uz = az + (RA() - 0.5) * bestD * spread;
        const ul = Math.hypot(ux, uy, uz) || 1;
        ux /= ul; uy /= ul; uz /= ul;
        world.spawnProjectile({
          kind: 'ciws', team: 'blue', sourceType: 'ciws', sourceId: c.id,
          targetProjId: bestKind === 'proj' ? bestTarget.id : null,
          targetJetId: bestKind === 'jet' ? bestTarget.id : null,
          x: bestMuzzle.x, y: bestMuzzle.y, z: bestMuzzle.z,
          vx: ux * 440, vy: uy * 440, vz: uz * 440,
          maxAge: 1.15
        });
      }
      world.fx({ type: 'ciwsFlash', x: bestMuzzle.x, y: bestMuzzle.y, z: bestMuzzle.z });
    }
  }

  // Periodic red air raids from north so blue air defense has real aircraft to intercept
  function stepRedRaidSpawner(dt) {
    if (world.params.redRaids === false || world.params.aiBattle === false) return;
    world.raidTimer = (world.raidTimer ?? 12) - dt;
    if (world.raidTimer > 0) return;
    world.raidTimer = 34 + RA() * 8;
    const activeRaiders = world.jets.filter((j) => j.team === 'red' && j.hp > 0).length;
    if (activeRaiders >= 4) return;
    const blueTargets = world.structures.filter((s) => s.alive && s.team === 'blue');
    const pickT = () => {
      if (!blueTargets.length) return { x: -430, z: 280 };
      const b = blueTargets[Math.floor(RA() * blueTargets.length)];
      return { x: b.x + (RA() - 0.5) * 50, z: b.z + (RA() - 0.5) * 50 };
    };
    const t1 = pickT(), t2 = pickT();
    world.jets.push(createRedRaider(world, t1.x, t1.z, 0));
    world.jets.push(createRedRaider(world, t2.x, t2.z, 1));
    world.log('侦察警报：红军 2 架攻击机从北面低空逼近蓝军基地，蓝军防空导弹与舰载近防炮进入拦截状态', 'bad');
  }

  world.step = (dt, env = {}) => {
    if (!(dt > 0)) return;
    world.waveTime = env.time !== undefined ? env.time : world.waveTime + dt;
    const total = Math.min(dt, 2.0);
    const n = Math.max(1, Math.ceil(total / 0.05));
    const h = total / n;
    const subEnv = { waves: env.waves || world.waves || [] };
    for (let i = 0; i < n; i++) {
      world.time += h;
      stepCarriers(world, h, subEnv);
      stepTanks(h, subEnv);
      stepJets(world, h, subEnv);
      stepProjectiles(h, subEnv);
      stepAirDefense(h);
      stepBlueCiws(h);
      stepRedRaidSpawner(h);

      // Automatic reinforcement keeps sandbox battle alive indefinitely
      if (world.params.autoReinforce) {
        world.reinTimer -= h;
        if (world.reinTimer <= 0) {
          world.reinTimer = 14;
          const blueAlive = world.tanks.filter((t) => t.alive && t.team === 'blue').length;
          const redAlive = world.tanks.filter((t) => t.alive && t.team === 'red').length;
          if (blueAlive < 16) world.spawnReinforcements('blue', Math.min(6, 16 - blueAlive));
          if (redAlive < 20) world.spawnReinforcements('red', Math.min(6, 20 - redAlive));
        }
      }

      // Clean smoldered wrecks after 120s and cap total stored tank objects (live + wrecks) to 90 for bounded memory/draw calls
      const wreckOverflow = world.tanks.some((t) => !t.alive && world.time - t.deathTime > 120) || world.tanks.length > 90;
      if (wreckOverflow) {
        world.tanks = world.tanks.filter((t) => t.alive || world.time - t.deathTime <= 120);
        if (world.tanks.length > 90) {
          const deadSorted = world.tanks.filter((t) => !t.alive).sort((a, b) => a.deathTime - b.deathTime);
          const removeIds = new Set(deadSorted.slice(0, world.tanks.length - 90).map((t) => t.id));
          world.tanks = world.tanks.filter((t) => !removeIds.has(t.id));
        }
        rebuildMaps();
      }
    }
    rebuildMaps();
  };

  world.drainFx = () => {
    const ev = world.fxEvents.slice();
    world.fxEvents.length = 0;
    return ev;
  };

  world.orderMoveTanks = (ids, wx, wz) => {
    let list = world.tanks.filter((t) => t.alive && t.team === 'blue');
    if (Array.isArray(ids) && ids.length) {
      const set = new Set(ids);
      list = list.filter((t) => set.has(t.id));
    }
    // Snap destination to land (never order tanks into sea) — compute before early return so return shape is stable
    let tx = wx, tz = wz;
    if (terrainHeight(tx, tz) < 1.35) {
      // Project offshore target directly onto dry beach band behind coastline at that latitude
      const cz0 = Math.max(-1050, Math.min(1050, wz));
      tx = coastLineX(cz0) - 75;
      tz = cz0;
      for (let r = 0; r <= 220; r += 10) {
        let found = false;
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
          const nx = coastLineX(cz0) - 75 + Math.cos(a) * r, nz = cz0 + Math.sin(a) * r;
          if (terrainHeight(nx, nz) >= 1.4) { tx = nx; tz = nz; found = true; break; }
        }
        if (found) break;
      }
      world.log('坦克不能下水：目标点已自动修正至最近可通行陆域', 'info');
    }
    if (!list.length) return { count: 0, x: tx, z: tz };
    const cx = list.reduce((s, t) => s + t.x, 0) / list.length;
    const cz = list.reduce((s, t) => s + t.z, 0) / list.length;
    const groupH = Math.atan2(tx - cx, tz - cz);
    const ch = Math.cos(groupH), sh = Math.sin(groupH);
    list.forEach((t, i) => {
      const col = (i % 3) - 1;
      const row = Math.floor(i / 3);
      const ox = col * 24, oz = row * 26;
      const gx = tx + ox * ch + oz * sh;
      const gz = tz - ox * sh + oz * ch;
      t.orderX = gx; t.orderZ = gz;
      t.hasOrder = true;
      t.mode = t.id === world.playerTankId ? 'player' : 'order';
      if (t.id === world.playerTankId) {
        // Player-driven tank follows waypoint on autopilot only if no throttle input
        t.mode = 'order';
      }
    });
    world.fx({ type: 'moveOrder', x: tx, y: terrainHeight(tx, tz), z: tz, kind: 'tank' });
    world.log(`已向 ${list.length} 辆蓝军坦克下达机动命令`, 'info');
    return { count: list.length, x: tx, z: tz };
  };

  world.orderFleetMove = (wx, wz) => {
    const deepOk = (x, z) => {
      if (!isNavigableWater(x, z)) return false;
      return isNavigableWater(x + 130, z) && isNavigableWater(x - 130, z) && isNavigableWater(x, z + 130) && isNavigableWater(x, z - 130);
    };
    const p = findNavigablePoint(wx, wz, deepOk, null, 2200);
    world.fleet.targetX = p.x;
    world.fleet.targetZ = p.z;
    world.fleet.mode = 'move';
    world.fx({ type: 'moveOrder', x: p.x, y: 0.5, z: p.z, kind: 'fleet' });
    world.log(`航母编队转进新海域：目标 (${p.x.toFixed(0)}, ${p.z.toFixed(0)})${p.corrected ? '（已修正至深水锚点）' : ''}`, 'info');
    return { x: p.x, z: p.z, corrected: p.corrected };
  };

  world.resumeFleetPatrol = () => {
    const f = world.fleet;
    let bestTh = 0, bestD = 1e9;
    for (let a = 0; a < Math.PI * 2; a += 0.01) {
      const gx = FLEET_PATROL.cx + FLEET_PATROL.a * Math.cos(a), gz = FLEET_PATROL.cz + FLEET_PATROL.b * Math.sin(a);
      const d = Math.hypot(gx - f.x, gz - f.z);
      if (d < bestD) { bestD = d; bestTh = a; }
    }
    f.theta = bestTh;
    f.mode = 'rejoin';
    world.fx({ type: 'moveOrder', x: f.x, y: 0.5, z: f.z, kind: 'fleet' });
    world.log('航母编队结束锚泊/机动，恢复近海椭圆形巡航航线', 'info');
  };

  world.callAirstrike = (targetX, targetZ, count = 4, opts = {}) => {
    let tx = targetX, tz = targetZ, targetIds = [];
    let cluster = null;
    if (typeof tx === 'number' && typeof tz === 'number') {
      const near = world.pickRedTargetNear(tx, tz, 220, { preferTanks: true });
      if (near) {
        targetIds = [];
        for (const t of world.tanks) {
          if (t.alive && t.team === 'red' && Math.hypot(t.x - tx, t.z - tz) < 250) targetIds.push(`tank:${t.id}`);
        }
        for (const s of world.structures) {
          if (s.alive && s.team === 'red' && Math.hypot(s.x - tx, s.z - tz) < 220) targetIds.push(`structure:${s.id}`);
        }
      } else {
        cluster = world.findBestStrikeCluster();
      }
    } else {
      cluster = world.findBestStrikeCluster();
    }
    if (cluster) {
      tx = cluster.x; tz = cluster.z; targetIds = cluster.targetIds;
    } else if (!targetIds.length) {
      targetIds = [];
    }

    const n = Math.max(1, Math.min(12, Math.round(count || 4)));
    const carrierIds = (opts.carrierIds && opts.carrierIds.length ? opts.carrierIds : world.carriers.map((c) => c.id));
    for (let k = 0; k < n; k++) {
      const cId = carrierIds[k % carrierIds.length];
      const wave = Math.floor(k / carrierIds.length);
      const ang = k * 2.39996;
      const rad = k === 0 ? 0 : 22 + (k % 3) * 18;
      world.launchQueue.push({
        delay: wave * 2.8 + (k % carrierIds.length) * 0.25,
        carrierId: cId,
        targetX: tx + Math.cos(ang) * rad,
        targetZ: tz + Math.sin(ang) * rad,
        targetIds: [...targetIds],
        playerControlled: Boolean(opts.playerControlled && k === 0),
        rapid: Boolean(opts.rapid)
      });
    }
    world.stats.airstrikesCalled++;
    world.fx({ type: 'strikeTargetDesignated', x: tx, y: terrainHeight(tx, tz), z: tz });
    world.log(`多航母联合空袭指令：${n} 架海隼-31 依次弹射升空，目标区 (${tx.toFixed(0)}, ${tz.toFixed(0)})${cluster ? '（自动锁定红军集群）' : ''}`, 'air');
    return { targetX: tx, targetZ: tz, count: n, targetIds };
  };

  world.spawnReinforcements = (team = 'blue', count = 2) => {
    const cap = team === 'blue' ? 24 : 30;
    const aliveNow = world.tanks.filter((t) => t.alive && t.team === team).length;
    const actual = Math.min(count, cap - aliveNow);
    if (actual <= 0) return [];
    const base = team === 'blue' ? { x: -468, z: 312, heading: -0.6 } : { x: -425, z: -405, heading: 0.8 };
    const occupied = world.tanks.filter((t) => t.alive).map((t) => ({ x: t.x, z: t.z }));
    const out = [];
    for (let i = 0; i < actual; i++) {
      const ox = (i % 3 - 1) * 26, oz = Math.floor(i / 3) * 28;
      const p = findNearestTankLand(base.x + ox, base.z + oz, occupied, 20, 180);
      occupied.push(p);
      const t = spawnTankFromSpec({ team, x: p.x, z: p.z, heading: base.heading, name: team === 'blue' ? '蓝军增援坦克排' : '红军预备队坦克' });
      out.push(t);
    }
    rebuildMaps();
    if (team === 'blue') world.stats.startBlue = Math.max(world.stats.startBlue, 16); // keep initial baseline for scoreboard context
    world.fx({ type: 'reinforce', x: base.x, y: terrainHeight(base.x, base.z), z: base.z, team });
    world.log(`${team === 'blue' ? '蓝军基地' : '红军后方'}增援 ${actual} 辆主战坦克抵达战场`, team === 'blue' ? 'good' : 'bad');
    return out;
  };

  world.enterTankControl = (id) => {
    const t = world.tanks.find((x) => x.id === id && x.alive && x.team === 'blue');
    if (!t) return null;
    if (world.playerTankId) {
      const prev = world._tankMap ? world._tankMap.get(world.playerTankId) : world.tanks.find((x) => x.id === world.playerTankId);
      if (prev && prev !== t) prev.mode = prev.hasOrder ? 'order' : 'ai';
    }
    t.mode = 'player';
    t.hasOrder = false;
    world.playerTankId = t.id;
    world.tankInput.throttle = 0;
    world.tankInput.steer = 0;
    world.tankInput.firing = false;
    return t;
  };

  world.selectNextBlueTank = (afterId = null) => {
    const alive = world.tanks.filter((t) => t.alive && t.team === 'blue');
    if (!alive.length) return null;
    const refId = afterId || world.playerTankId;
    const idx = alive.findIndex((t) => t.id === refId);
    return alive[(idx + 1) % alive.length];
  };

  world.firePlayerTankAt = (aimX, aimY, aimZ) => {
    const t = world.playerTankId ? world._tankMap.get(world.playerTankId) : null;
    if (!t || !t.alive || t.cooldown > 0) return false;
    fireTankShell(t, aimX, aimY, aimZ, true, 0);
    return true;
  };

  world.enterJetControl = (id) => {
    const j = world.jets.find((x) => x.id === id);
    if (!j) return null;
    if (j.state === 'catPre' || j.state === 'catRun') {
      j.playerAfterLaunch = true;
      world.playerJetId = j.id;
      return j;
    }
    if (j.state === 'deckRoll' || j.state === 'landed') return null;
    j.state = 'player';
    j.playerControlled = true;
    j.playerAfterLaunch = false;
    j.playerThrottle = clamp((j.speed || 120) / 190 - 0.15, 0.25, 0.92);
    j.gearTarget = 0; j.hookTarget = 0;
    world.playerJetId = j.id;
    world.log(`已手动接管舰载机：海隼-31（机号 ${j.code}），空格发射空地导弹`, 'air');
    return j;
  };

  world.launchPlayerJet = (carrierId = null) => {
    const cluster = world.findBestStrikeCluster();
    const tx = cluster ? cluster.x : -280, tz = cluster ? cluster.z : -50;
    const cid = carrierId || world.carriers[0].id;
    const r = world.callAirstrike(tx, tz, 1, { playerControlled: true, rapid: true, carrierIds: [cid] });
    void r;
    world.log(`旗舰紧急放飞手动驾驶战机，弹射后自动接管`, 'air');
    return true;
  };

  world.returnJetHome = (jetId = null) => {
    const n = returnJetsHome(world, jetId);
    if (n > 0) world.log(`已下达返航指令：${n} 架舰载机转入 3.5° 自动着舰航线`, 'info');
    return n;
  };

  world.fireAirMissile = (targetX, targetZ, opts = {}) => {
    const candidates = world.jets.filter((j) =>
      j.y > 30 && (j.state === 'player' || j.state === 'strike' || j.state === 'egress' || j.state === 'loiter' || (j.state === 'return' && !j.final))
    );
    let shooter = null;
    if (opts.fromJetId) shooter = candidates.find((j) => j.id === opts.fromJetId) || null;
    if (!shooter && world.playerJetId) shooter = candidates.find((j) => j.id === world.playerJetId) || null;
    if (!shooter && candidates.length) {
      shooter = candidates.slice().sort((a, b) =>
        Math.hypot(a.x - targetX, a.z - targetZ) - Math.hypot(b.x - targetX, b.z - targetZ)
      )[0];
    }
    if (!shooter) {
      world.callAirstrike(targetX, targetZ, 1, { rapid: true });
      world.log('当前无在空战机，已从航母紧急弹射 1 架对地攻击机执行导弹打击', 'air');
      return { mode: 'launchedStrike' };
    }
    shooter.missileCd = shooter.missileCd || 0;
    if (shooter.missileCd > world.time - 0.01 && shooter.lastMissileAt && world.time - shooter.lastMissileAt < 0.32) {
      return { mode: 'cooldown' };
    }
    shooter.lastMissileAt = world.time;
    const ty = terrainHeight(targetX, targetZ);
    const near = world.pickRedTargetNear(targetX, targetZ, 95, { preferTanks: true });
    const tx = near ? near.x : targetX, tz = near ? near.z : targetZ;
    const vx = Math.sin(shooter.heading), vz = Math.cos(shooter.heading);
    world.spawnProjectile({
      kind: 'missile', team: 'blue', sourceType: 'air', sourceId: shooter.id,
      x: shooter.x + vx * 8, y: shooter.y - 1.6, z: shooter.z + vz * 8,
      vx: shooter.vx + vx * 55, vy: shooter.vy * 0.5 - 4, vz: shooter.vz + vz * 55,
      targetX: tx, targetY: (near ? ty + 1.4 : ty + 0.5), targetZ: tz,
      targetKey: near ? near.key : null,
      damage: 118, splash: 64, splashRadius: 17, maxAge: 28
    });
    world.stats.missilesFired++;
    world.fx({ type: 'weaponRelease', kind: 'missile', x: shooter.x, y: shooter.y, z: shooter.z });
    return { mode: 'missile', jetId: shooter.id };
  };

  world.aliveCounts = () => {
    let blue = 0, red = 0;
    for (const t of world.tanks) if (t.alive) { if (t.team === 'blue') blue++; else red++; }
    return { blue, red };
  };

  world.reset();
  return world;
}
