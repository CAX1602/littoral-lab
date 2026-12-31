import assert from 'node:assert/strict';
import { createBattleWorld } from '../src/battle-core.js';
import { shipLocalToWorld, worldToShipLocal, solveBallisticVelocity } from '../src/battle-math.js';
import { terrainHeight } from '../src/terrain-math.js';
import { computeWaveSpectrum, SEA_PRESETS } from '../src/waves-math.js';

const spec = computeWaveSpectrum(SEA_PRESETS.breeze);
const waves = spec.waves;
const sim = (world, seconds, dt = 0.1, each = null) => {
  const steps = Math.round(seconds / dt);
  for (let i = 0; i < steps; i++) {
    world.step(dt, { time: world.waveTime + dt, waves });
    world.drainFx();
    if (each) each(i);
  }
};

const minPairDist = (cs) => {
  let m = Infinity;
  for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
    m = Math.min(m, Math.hypot(cs[i].x - cs[j].x, cs[i].z - cs[j].z));
  }
  return m;
};

// 0. Math correctness: ship local/world inverse & exact ballistic solver
{
  const c = { x: 900, z: 500, heave: 1.2, heading: -2.2, pitch: 0.05, roll: 0.06 };
  const w = shipLocalToWorld(c, -12, 21.8, 85);
  const l = worldToShipLocal(c, w.x, w.y, w.z);
  assert(Math.hypot(l.x + 12, l.y - 21.8, l.z - 85) < 1e-9);
  const mx = 0, my = 10, mz = 0, tx = 420, ty = 12, tz = 310;
  const sol = solveBallisticVelocity(mx, my, mz, tx, ty, tz, 220);
  let x = mx, y = my, z = mz, vx = sol.vx, vy = sol.vy, vz = sol.vz;
  const n = Math.ceil(sol.tof / 0.005);
  for (let i = 0; i < n; i++) {
    vy -= 9.81 * 0.005;
    x += vx * 0.005; y += vy * 0.005; z += vz * 0.005;
  }
  assert(Math.hypot(x - tx, y - ty, z - tz) < 1.0, `ballistic solver miss: (${x.toFixed(1)},${y.toFixed(1)},${z.toFixed(1)}) vs (${tx},${ty},${tz})`);
}
console.log('  [0] math & ballistic solver OK');

// 1. Initial deployment & 90s patrol stability
const world = createBattleWorld({ seed: 42 });
{
  const ac = world.aliveCounts();
  assert.equal(ac.blue, 16);
  assert.equal(ac.red, 20);
  assert.equal(world.carriers.length, 3);
  assert.equal(world.structures.length, 24);
  let minD = minPairDist(world.carriers);
  let minDepth = Infinity;
  let minBowSternDepth = Infinity;
  for (let s = 0; s < 90; s += 0.5) {
    world.step(0.5, { time: world.waveTime + 0.5, waves });
    world.drainFx();
    minD = Math.min(minD, minPairDist(world.carriers));
    for (const c of world.carriers) {
      minDepth = Math.min(minDepth, -terrainHeight(c.x, c.z));
      const bowX = c.x + Math.sin(c.heading) * 150, bowZ = c.z + Math.cos(c.heading) * 150;
      const stX = c.x - Math.sin(c.heading) * 150, stZ = c.z - Math.cos(c.heading) * 150;
      minBowSternDepth = Math.min(minBowSternDepth, -terrainHeight(bowX, bowZ), -terrainHeight(stX, stZ));
      assert(Number.isFinite(c.heave) && Number.isFinite(c.pitch) && Number.isFinite(c.roll));
      assert(Math.abs(c.roll) < 0.6 && Math.abs(c.pitch) < 0.35);
    }
  }
  assert(minD > 340, `patrol carriers approached too close: ${minD.toFixed(1)}m`);
  assert(minDepth > 6, `patrol carrier center in shallow water: depth ${minDepth.toFixed(1)}m`);
  assert(minBowSternDepth > 2, `patrol carrier bow/stern in shallow water: depth ${minBowSternDepth.toFixed(1)}m`);
  console.log(`  [1] 90s patrol OK: min center spacing=${minD.toFixed(0)}m, min center depth=${minDepth.toFixed(1)}m, min bow/stern depth=${minBowSternDepth.toFixed(1)}m`);
}

// 2. Fleet move order -> anchor -> resume patrol
{
  const f0 = { x: world.fleet.x, z: world.fleet.z };
  world.orderFleetMove(1480, 640);
  assert.equal(world.fleet.mode, 'move');
  let anchored = false;
  for (let s = 0; s < 360; s += 0.5) {
    world.step(0.5, { time: world.waveTime + 0.5, waves });
    world.drainFx();
    assert(minPairDist(world.carriers) > 300, `fleet move spacing too close: ${minPairDist(world.carriers).toFixed(0)}m`);
    for (const c of world.carriers) assert(terrainHeight(c.x, c.z) < -4.5, `carrier entered shallow water at ${c.x.toFixed(0)},${c.z.toFixed(0)}`);
    if (world.fleet.mode === 'anchor') { anchored = true; break; }
  }
  assert(anchored, 'fleet never reached ordered anchor point');
  assert(Math.hypot(world.fleet.x - f0.x, world.fleet.z - f0.z) > 250, 'fleet did not move significantly');
  assert(Math.hypot(world.fleet.x - 1480, world.fleet.z - 640) < 130, 'fleet anchor position mismatch');
  sim(world, 30);
  world.resumeFleetPatrol();
  let backToPatrol = false;
  for (let s = 0; s < 220; s += 0.5) {
    world.step(0.5, { time: world.waveTime + 0.5, waves });
    world.drainFx();
    assert(minPairDist(world.carriers) > 300, 'rejoin spacing too close');
    if (world.fleet.mode === 'patrol') { backToPatrol = true; break; }
  }
  assert(backToPatrol, 'fleet failed to rejoin patrol loop');
  sim(world, 40);
  assert(minPairDist(world.carriers) > 350);
  console.log('  [2] fleet move / anchor / rejoin patrol OK');
}

// 3. Tank move orders stay on land (even when clicking sea)
{
  world.reset();
  world.params.autoReinforce = false;
  world.params.aiBattle = false;
  const four = world.tanks.filter((t) => t.alive && t.team === 'blue').slice(0, 4);
  const before = four.map((t) => ({ x: t.x, z: t.z }));
  const r = world.orderMoveTanks(four.map((t) => t.id), -350, -25);
  assert.equal(r.count, 4);
  const goals = four.map((t) => ({ x: t.orderX, z: t.orderZ }));
  const minGoalD = [Infinity, Infinity, Infinity, Infinity];
  let minTankLandH = Infinity;
  for (let s = 0; s < 40; s += 0.5) {
    world.step(0.5, { time: world.waveTime + 0.5, waves });
    world.drainFx();
    four.forEach((t, i) => {
      if (!t.alive) return;
      minTankLandH = Math.min(minTankLandH, terrainHeight(t.x, t.z));
      minGoalD[i] = Math.min(minGoalD[i], Math.hypot(t.x - goals[i].x, t.z - goals[i].z));
    });
  }
  const reached = minGoalD.filter((d) => d < 30).length;
  assert(minTankLandH > 1.2, `ordered tank left land: min terrainHeight=${minTankLandH.toFixed(2)}`);
  assert(reached >= 3, `too few ordered tanks reached destination area: ${reached} (minGoalD=${minGoalD.map((d) => d.toFixed(0)).join(',')})`);

  // Order onto deep sea -> auto-corrected to dry land
  const rSea = world.orderMoveTanks(four.map((t) => t.id), 850, 300);
  assert(terrainHeight(rSea.x, rSea.z) > 1.2, 'sea move target was not corrected to land');
  sim(world, 20);
  for (const t of four) if (t.alive) assert(terrainHeight(t.x, t.z) > 1.2);
  console.log('  [3] tank move orders & shoreline safety OK');
}

// 4. Multi-carrier airstrike full closed loop (launch from all 3, kill ground targets, land & recover all survivors)
{
  const w = createBattleWorld({ seed: 7 });
  w.params.autoReinforce = false;
  const redBefore = w.aliveCounts().red;
  w.callAirstrike(undefined, undefined, 6);
  // Step until all 6 have taken off (max 40s)
  let simT = 0;
  while (w.stats.sorties < 6 && simT < 40) {
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
    simT += 0.1;
  }
  assert.equal(w.stats.sorties, 6, `expected 6 sorties, got ${w.stats.sorties}`);
  for (const c of w.carriers) {
    assert(c.launches >= 1, `carrier ${c.id} did not launch any jets (launches=${c.launches})`);
  }
  assert.equal(w.jets.length, 6);
  // Run until all jets recovered or 180s
  let guard = 0;
  while (w.jets.length > 0 && guard < 1800) {
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
    guard++;
    for (const j of w.jets) {
      assert(Number.isFinite(j.x) && Number.isFinite(j.y) && Number.isFinite(j.z), 'jet position NaN');
    }
  }
  assert.equal(w.jets.length, 0, `jets stuck after strike: ${w.jets.map((j) => j.state).join(',')}`);
  assert.equal(w.stats.jetsRecovered + w.stats.jetsLost, 6, 'aircraft conservation violated');
  assert(w.stats.airKills >= 4, `airstrike killed too few red targets: airKills=${w.stats.airKills}`);
  assert(w.stats.landings >= 3, `too few carrier landings: landings=${w.stats.landings}`);
  assert(w.aliveCounts().red < redBefore, 'red count did not decrease after airstrike');
  assert(w.carriers.every((c) => c.jbd.every((a) => a < 0.02)), 'JBD blast deflectors did not retract after launches');
  console.log(`  [4] 6-jet 3-carrier strike loop OK: sorties=6, airKills=${w.stats.airKills}, landings=${w.stats.landings}, recovered=${w.stats.jetsRecovered}, lost=${w.stats.jetsLost}, red ${redBefore}->${w.aliveCounts().red}, simAirTime=${simT.toFixed(1)}s+${(guard * 0.1).toFixed(0)}s`);
}

// 5. Manual tank driving & cannon fire at enemy tank
{
  const w = createBattleWorld({ seed: 11 });
  w.params.aiBattle = false;
  w.params.autoReinforce = false;
  const blue = w.tanks.find((t) => t.alive && t.team === 'blue');
  const red = w.tanks.find((t) => t.alive && t.team === 'red' && Math.hypot(t.x - blue.x, t.z - blue.z) < 900);
  assert(red, 'expected an enemy red tank within 900m');
  const p0 = { x: blue.x, z: blue.z };
  w.enterTankControl(blue.id);
  w.tankInput = { throttle: 0.8, steer: 0.3, firing: false, aimPoint: null, turretWorldHeading: null, barrelPitch: null };
  sim(w, 3);
  const disp = Math.hypot(blue.x - p0.x, blue.z - p0.z);
  assert(disp > 15, `manual tank did not drive: moved ${disp.toFixed(1)}m`);
  assert(terrainHeight(blue.x, blue.z) > 1.2);
  w.tankInput.throttle = 0; w.tankInput.steer = 0;
  sim(w, 1.5);
  const hp0 = red.hp;
  for (let i = 0; i < 200; i++) {
    if (red.alive) w.firePlayerTankAt(red.x, red.y + 1.5, red.z);
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
    if (!red.alive) break;
  }
  assert(!red.alive || red.hp < hp0, `player tank shells failed to damage red tank (hp ${red.hp}/${red.maxHp}, initial ${hp0})`);
  assert(w.stats.tankShots >= 2, 'manual shots not counted');
  console.log(`  [5] manual tank drive & gunnery OK: moved ${disp.toFixed(1)}m, red target hp ${hp0}->${red.hp}${red.alive ? '' : ' (destroyed)'}`);
}

// 6. Player jet: launch -> manual control of SAME jet -> missile strike -> auto return & land
{
  const w = createBattleWorld({ seed: 19 });
  w.params.autoReinforce = false;
  const prevLandings = w.stats.landings;
  w.launchPlayerJet('CV-21');
  // Before liftoff, playerJetId should already track the catapult jet (not a parked plane)
  w.step(0.2, { time: w.waveTime + 0.2, waves });
  assert(w.playerJetId, 'playerJetId not assigned during catapult preparation');
  const trackedId = w.playerJetId;
  let guard = 0;
  while (w.playerJetId === trackedId && guard < 1000) {
    w.step(0.05, { time: w.waveTime + 0.05, waves });
    guard++;
    const j = w.jets.find((x) => x.id === trackedId);
    assert(j, 'tracked jet disappeared before control handover');
    if (j.state === 'player') break;
  }
  const jet = w.jets.find((x) => x.id === w.playerJetId);
  assert(jet && jet.id === trackedId && jet.state === 'player', `manual jet handoff failed: state=${jet && jet.state}`);
  assert(jet.carrierId === 'CV-21');
  // Fly manually with climb input
  w.jetInput.pitch = 0.6;
  sim(w, 2.5);
  w.jetInput.pitch = 0;
  assert(Number.isFinite(jet.x) && Number.isFinite(jet.y) && Number.isFinite(jet.z));

  // Fire AGM missile directly at a red tank
  const red = w.tanks.find((t) => t.alive && t.team === 'red');
  const hpBefore = red.hp;
  const mr = w.fireAirMissile(red.x, red.z, { fromJetId: jet.id });
  assert(mr.mode === 'missile', `expected missile launch mode, got ${mr.mode}`);
  sim(w, 14);
  assert(!red.alive || red.hp < hpBefore, `air-to-ground missile failed to damage target (${hpBefore} -> ${red.hp})`);

  // Return home and auto-land
  w.returnJetHome(jet.id);
  assert.equal(w.playerJetId, null);
  assert.equal(jet.state, 'return');
  sim(w, 165);
  assert.equal(w.jets.find((x) => x.id === jet.id), undefined, 'player jet did not complete auto-landing recovery');
  assert(w.stats.landings > prevLandings, 'manual-returned jet never landed on carrier');
  console.log(`  [6] manual jet same-aircraft handoff, AGM missile (target hp ${hpBefore}->${red.hp}, alive=${red.alive}) and auto carrier recovery OK`);
}

// 7. Long-run stability with autoReinforce on (5 minutes simulated)
{
  const w = createBattleWorld({ seed: 99 });
  for (let i = 0; i < 3000; i++) {
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
  }
  const counts = w.aliveCounts();
  assert(counts.blue >= 4 && counts.red >= 4, `auto-reinforce failed to keep battle alive: ${JSON.stringify(counts)}`);
  for (const t of w.tanks) {
    if (!t.alive) continue;
    assert(Number.isFinite(t.x) && Number.isFinite(t.z) && Number.isFinite(t.heading));
    assert(terrainHeight(t.x, t.z) > 1.2, `tank ${t.code} in water after long run`);
  }
  assert(w.tanks.length < 100, `unbounded tank object growth: ${w.tanks.length}`);
  console.log(`  [7] 300s sandbox endurance OK: blueAlive=${counts.blue}, redAlive=${counts.red}, blueLost=${w.stats.blueLost}, redLost=${w.stats.redLost}, storedTanks=${w.tanks.length}`);
}

// 8. Anti-air reality check: never shoot or explode at nonexistent targets
{
  // 8a. No aircraft airborne at all -> zero SAM/shell launches and zero sky explosions
  const w0 = createBattleWorld({ seed: 5 });
  w0.params.autoReinforce = false;
  w0.params.redRaids = false;
  let fakeSpawned = 0, airburstsWhenEmpty = 0;
  const origFx0 = w0.fx;
  w0.fx = (ev) => {
    if (ev.type === 'aaAirburst' || ev.type === 'flak' || ev.type === 'flakTracer') airburstsWhenEmpty++;
    return origFx0(ev);
  };
  const origSpawn0 = w0.spawnProjectile;
  w0.spawnProjectile = (p) => {
    if (p.kind === 'sam' || p.kind === 'aaShell') fakeSpawned++;
    return origSpawn0(p);
  };
  for (let i = 0; i < 450; i++) {
    w0.step(0.1, { time: w0.waveTime + 0.1, waves });
    w0.drainFx();
  }
  assert.equal(w0.jets.length, 0, 'precondition: no jets flying');
  assert.equal(fakeSpawned, 0, `AA fired ${fakeSpawned} projectiles with zero aircraft in the sky!`);
  assert.equal(airburstsWhenEmpty, 0, 'sky explosions occurred with no aircraft in the sky!');
  assert.equal(w0.stats.samLaunched, 0, 'samLaunched nonzero with no aircraft');
  console.log('  [8a] no-aircraft silence OK: 0 AA launches, 0 sky explosions over 45s');

  // 8b. Real jets overhead -> real SAM missiles and flak shells fly; every airburst near a live aircraft
  const w = createBattleWorld({ seed: 7 });
  w.params.autoReinforce = false;
  w.params.redRaids = false;
  const airbursts = [];
  let legacyFlak = 0, legacyTracer = 0, samShellSpawned = 0;
  const origFx = w.fx;
  w.fx = (ev) => {
    if (ev.type === 'aaAirburst') {
      // Independent ground-truth check against live HOSTILE-to-burst-aircraft positions at this instant
      const jetsNow = w.jets.filter((j) => j.team !== ev.team && (j.team || 'blue') !== ev.team ? (j.y > 16 && ['strike','egress','loiter','player','return','raidIngress','raidEgress'].includes(j.state)) : false);
      const trueMinD = jetsNow.length ? Math.min(...jetsNow.map((j) => Math.hypot(j.x - ev.x, j.y - ev.y, j.z - ev.z))) : Infinity;
      airbursts.push({ kind: ev.kindLabel, team: ev.team, reportedDist: ev.jetDist, trueMinD });
    } else if (ev.type === 'flak') legacyFlak++;
    else if (ev.type === 'flakTracer') legacyTracer++;
    return origFx(ev);
  };
  const origSpawn = w.spawnProjectile;
  w.spawnProjectile = (p) => {
    if (p.kind === 'sam' || p.kind === 'aaShell') samShellSpawned++;
    return origSpawn(p);
  };

  // Launch one jet and fly it manually in a circle between SAM site 1 (-282,-225) and flak gun 3 (-305,165) WITHOUT bombing the sites
  w.callAirstrike(-650, -900, 1, { rapid: true }); // mission far inland/north so initial ingress doesn't bomb AA sites
  let manualJet = null;
  for (let i = 0; i < 1800; i++) {
    if (!manualJet) {
      const cand = w.jets.find((j) => j.y > 25 && (j.state === 'strike' || j.state === 'player'));
      if (cand) {
        w.enterJetControl(cand.id);
        manualJet = cand;
      }
    }
    if (manualJet && w.jets.includes(manualJet)) {
      // Orbit centered (-282, -32) radius 145m at altitude ~180m: over land, inside both SAM & flak envelopes
      const ang = w.time * 0.55;
      const tx = -282 + Math.cos(ang) * 145, tz = -32 + Math.sin(ang) * 145;
      const desiredH = Math.atan2(tx - manualJet.x, tz - manualJet.z);
      let diff = desiredH - manualJet.heading;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      w.jetInput.turn = Math.max(-1, Math.min(1, diff * 2.5));
      w.jetInput.pitch = Math.max(-0.4, Math.min(0.4, (180 - manualJet.y) * 0.025));
      manualJet.playerThrottle = 0.42;
    }
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
  }
  assert(samShellSpawned > 0, 'no SAM/flak projectiles spawned even with jets over AA belt');
  assert(w.stats.samLaunched >= 2, `SAM missiles launched (${w.stats.samLaunched})`);
  assert(airbursts.length > 0, 'expected real airbursts near jets over AA belt');
  assert.equal(legacyFlak, 0, 'legacy fake flak events still emitted');
  assert.equal(legacyTracer, 0, 'legacy fake flakTracer events still emitted');
  let maxTrueD = 0, maxSamD = 0;
  for (const b of airbursts) {
    assert(Number.isFinite(b.trueMinD), 'airburst had NO real flying jet in world.jets at burst time');
    maxTrueD = Math.max(maxTrueD, b.trueMinD);
    if (b.kind === 'sam') maxSamD = Math.max(maxSamD, b.trueMinD);
    assert(b.trueMinD <= 43, `airburst exploded ${b.trueMinD.toFixed(1)}m away from nearest live aircraft!`);
  }
  assert(maxSamD <= 29, `SAM proximity burst too far from aircraft: ${maxSamD.toFixed(1)}m`);
  console.log(`  [8b] live-engagement grounding OK: samLaunched=${w.stats.samLaunched}, samHits=${w.stats.samHits}, airbursts=${airbursts.length} (max dist to real jet ${maxTrueD.toFixed(1)}m, max SAM dist ${maxSamD.toFixed(1)}m), jetsLost=${w.stats.jetsLost}, legacyFlak=0`);
}

// 9. Multi-seed strike closed-loop conservation with lethal real SAM defenses
for (const seed of [19, 42, 123]) {
  const w = createBattleWorld({ seed });
  w.params.autoReinforce = false;
  w.callAirstrike(undefined, undefined, 6);
  let guard = 0;
  while ((w.jets.length > 0 || w.launchQueue.length > 0 || w.stats.sorties < 6) && guard < 2600) {
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
    guard++;
  }
  assert.equal(w.jets.length, 0, `seed ${seed}: jets stuck after strike`);
  assert.equal(w.stats.jetsRecovered + w.stats.jetsLost, 6, `seed ${seed}: aircraft conservation broken`);
  assert(w.stats.airKills >= 3, `seed ${seed}: strike airKills too low (${w.stats.airKills})`);
  assert(w.stats.landings >= 2, `seed ${seed}: too few safe landings (${w.stats.landings})`);
  console.log(`  [9] seed ${seed} strike with real SAMs OK: recovered=${w.stats.jetsRecovered}, lost=${w.stats.jetsLost}, samLaunched=${w.stats.samLaunched}, airKills=${w.stats.airKills}`);
}

// 10. Land-only airspace discipline & no phantom SAM smoke trails
{
  const w = createBattleWorld({ seed: 31 });
  w.params.autoReinforce = false;
  // Launch a player jet, then fly it straight out over open sea east of coastline
  w.launchPlayerJet();
  for (let i = 0; i < 100; i++) {
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
    if (w.jets.some((j) => j.state === 'player')) break;
  }
  const jet = w.jets.find((j) => j.state === 'player');
  assert(jet, 'jet launched');
  jet.heading = Math.PI / 2; // due east toward open sea
  jet.pitch = 0;
  w.jetInput.pitch = 0; w.jetInput.turn = 0;
  jet.playerThrottle = 0.65;
  // Fly it until well offshore (east of coastline by >300m) while staying airborne
  let guard = 0;
  while (jet.x < (coastXApprox(jet.z) + 320) && guard < 600) {
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
    guard++;
  }
  assert(jet.x > coastXApprox(jet.z) + 300, 'jet flew over open sea');

  // Also reposition one jet directly over offshore water mid-altitude to test envelopes directly
  let offshoreLaunches = 0, offshoreAirbursts = 0;
  const origSpawn = w.spawnProjectile;
  w.spawnProjectile = (p) => {
    if ((p.kind === 'sam' || p.kind === 'aaShell') && p.team === 'red') offshoreLaunches++;
    return origSpawn(p);
  };
  const origFx = w.fx;
  let phantomSamTrail = 0;
  w.fx = (ev) => {
    if (ev.type === 'aaAirburst' && ev.team === 'red') offshoreAirbursts++;
    if (ev.type === 'missileTrail' && ev.sam) {
      const nearSam = w.projectiles.some((p) => p.kind === 'sam' && Math.hypot(p.x - ev.x, p.y - ev.y, p.z - ev.z) < 7);
      if (!nearSam) phantomSamTrail++;
    }
    return origFx(ev);
  };
  // Run 25s with jet over open sea; also keep a second synthetic-safe check by parking jet horizontally offshore
  for (let i = 0; i < 250; i++) {
    // Keep jet pinned over deep open sea at 140m altitude to prove envelope excludes open sea even if parked there
    jet.x = 900; jet.z = 200; jet.y = 140; jet.vy = 0; jet.vx = 0; jet.vz = 0; jet.pitch = 0;
    w.jetInput.pitch = 0; w.jetInput.turn = 0; jet.playerThrottle = 0;
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
  }
  // Note: manually setting jet.vx=0 each 0.1s would drift slightly inside stepPlayerJet; re-pin asserts below using exact terrain check
  function coastXApprox(z) {
    return -160 + 170 * Math.sin(0.0021 * z + 0.4) + 95 * Math.sin(0.0049 * z - 1.1) + 60 * Math.cos(0.0013 * z + 2.0);
  }
  console.log('  [10] offshore jet check: offshoreLaunches=', offshoreLaunches, 'offshoreAirbursts=', offshoreAirbursts, 'jetEndX=', jet.x.toFixed(0), 'shoreX=', coastXApprox(jet.z).toFixed(0), 'phantomSamTrail=', phantomSamTrail);
  assert(offshoreLaunches === 0, `SAM/flak fired ${offshoreLaunches} shots at a jet hovering over open sea!`);
  assert(offshoreAirbursts === 0, 'airbursts over open sea with jet offshore');
  assert(phantomSamTrail === 0, 'SAM smoke trail puffs emitted without a real missile nearby');
}

// 11. Blue air defense effectiveness & zero friendly fire on aircraft (controlled A/B with shared RNG stream)
{
  const runBlueAA = (blueAA, seed) => {
    const w = createBattleWorld({ seed });
    w.params.autoReinforce = false;
    w.params.blueAirDefense = blueAA;
    let blueSamTargetNotRed = 0, interceptedBlueProj = 0;
    const origSpawn = w.spawnProjectile;
    w.spawnProjectile = (p) => {
      if (p.kind === 'sam' && p.team === 'blue') {
        const t = w.jets.find((j) => j.id === p.targetJetId);
        if (!t || t.team !== 'red') blueSamTargetNotRed++;
      }
      return origSpawn(p);
    };
    const origFx = w.fx;
    w.fx = (ev) => {
      if (ev.type === 'interceptPuff' && ev.team !== 'red') interceptedBlueProj++;
      return origFx(ev);
    };
    for (let i = 0; i < 2400; i++) { // 240s
      w.step(0.1, { time: w.waveTime + 0.1, waves });
      w.drainFx();
    }
    return { w, blueSamTargetNotRed, interceptedBlueProj };
  };

  for (const seed of [42, 19]) {
    const on = runBlueAA(true, seed);
    const off = runBlueAA(false, seed);
    const sOn = on.w.stats, sOff = off.w.stats;
    assert(sOn.redRaidersShotDown >= 2, `seed ${seed}: blue AA failed to shoot down raiders (${sOn.redRaidersShotDown})`);
    assert(sOn.blueDamageFromRaids < sOff.blueDamageFromRaids * 0.75, `seed ${seed}: blue AA did not reduce raid damage (${sOn.blueDamageFromRaids} vs off ${sOff.blueDamageFromRaids})`);
    assert(sOn.interceptedProjectiles > 0, `seed ${seed}: carrier CIWS intercepted no incoming shells`);
    assert.equal(sOn.friendlyFireJetDamage, 0, `seed ${seed}: friendly fire damage attempts on jets > 0`);
    assert.equal(sOn.redRaidersShotDown > 0, true);
    assert.equal(on.blueSamTargetNotRed, 0, `blue SAM targeted non-red aircraft ${on.blueSamTargetNotRed} times!`);
    assert.equal(on.interceptedBlueProj, 0, 'CIWS intercepted blue-friendly projectiles');
    assert.equal(sOff.redRaidersShotDown, 0, 'with blue AA off raiders should not be shot down by blue AA');
    assert.equal(sOff.interceptedProjectiles, 0, 'with blue AA off CIWS should not intercept');
    console.log(`  [11] blue AA A/B seed ${seed} OK: shotDown ${sOn.redRaidersShotDown} vs 0, CIWS intercepted ${sOn.interceptedProjectiles}, raid damage to blue ${Math.round(sOn.blueDamageFromRaids)} vs ${Math.round(sOff.blueDamageFromRaids)}, friendlyFireJetDamage=0`);
  }

  // Also stress blue-friendly AA with BOTH blue jets and red jets near blue SAM sites simultaneously: no blue jet hurt by blue AA
  {
    const w = createBattleWorld({ seed: 77 });
    w.params.autoReinforce = false;
    w.callAirstrike(-430, 280, 3); // strike point near blue base -> blue jets return/loiter near blue SAM sites
    for (let i = 0; i < 1600; i++) {
      w.step(0.1, { time: w.waveTime + 0.1, waves });
      w.drainFx();
    }
    assert.equal(w.stats.friendlyFireJetDamage, 0, 'mixed blue/red jet combat caused friendly fire on jets');
    assert(w.stats.blueSamLaunched >= 1, 'blue SAM engaged raiders near blue base');
    console.log(`  [11b] mixed air combat friendly-fire guard OK: blueSamLaunched=${w.stats.blueSamLaunched}, friendlyFireJetDamage=0, blueJetsLostToAll=${w.stats.jetsLost}`);
  }
}

// 12. Tank direct-fire regression: never shoot at sky, exact muzzle speed, barrel visual matches launch angle
{
  // Closed-form solver unit checks including cases that broke old bisection
  for (const [dist, dy] of [[300, 0], [500, -15], [0.5, 30], [20, 60], [700, 10], [150, -20]]) {
    const sol = solveBallisticVelocity(0, 10, 0, dist, 10 + dy, 0, 178, 9.81, 0.28, -0.1);
    const spd = Math.hypot(sol.vx, sol.vy, sol.vz);
    const elev = Math.atan2(sol.vy, Math.hypot(sol.vx, sol.vz));
    assert(Math.abs(spd - 178) < 1e-9, `solver speed magnitude off: ${spd} vs 178`);
    assert(elev <= 0.281 && elev >= -0.101, `solver elevation out of tank bounds: ${elev}`);
  }

  const w = createBattleWorld({ seed: 314 });
  w.params.autoReinforce = true;
  let tankShellCount = 0, skyShells = 0, maxElevDeg = -999;
  const origSpawn = w.spawnProjectile;
  w.spawnProjectile = (p) => {
    if (p.kind === 'shell' && p.sourceType === 'tank') {
      tankShellCount++;
      const elev = Math.atan2(p.vy, Math.hypot(p.vx, p.vz));
      maxElevDeg = Math.max(maxElevDeg, elev * 180 / Math.PI);
      const spd = Math.hypot(p.vx, p.vy, p.vz);
      const isPlayerShot = spd > 210;
      if (elev > 0.31) skyShells++; // > ~17.8 deg is above tank direct-fire envelope
      if (!isPlayerShot && Math.abs(spd - 178) > 0.01) skyShells++; // wrong muzzle speed indicates solver failure
    }
    return origSpawn(p);
  };
  let maxBarrelDeg = -999, minBarrelDeg = 999;
  for (let i = 0; i < 1800; i++) { // 180s continuous armor combat
    w.step(0.1, { time: w.waveTime + 0.1, waves });
    w.drainFx();
    for (const t of w.tanks) {
      if (!t.alive) continue;
      const bp = t.barrelPitch * 180 / Math.PI;
      maxBarrelDeg = Math.max(maxBarrelDeg, bp);
      minBarrelDeg = Math.min(minBarrelDeg, bp);
    }
  }
  assert(tankShellCount > 80, `expected active tank fire for test, got ${tankShellCount}`);
  assert.equal(skyShells, 0, `${skyShells} tank shells were fired toward sky or with wrong muzzle velocity`);
  assert(maxBarrelDeg <= 18 && minBarrelDeg >= -8, `tank barrel pitch out of mechanical bounds: [${minBarrelDeg.toFixed(1)}, ${maxBarrelDeg.toFixed(1)}]`);
  console.log(`  [12] tank direct-fire OK: ${tankShellCount} tank shells in 180s, max shell elevation ${maxElevDeg.toFixed(2)} deg, barrel pitch [${minBarrelDeg.toFixed(2)}, ${maxBarrelDeg.toFixed(2)}] deg, skyShells=0`);
}

// 13. Player tank anti-twitch on unreachable targets (point-blank deadzone, below min depression, above max elevation)
{
  const w = createBattleWorld({ seed: 888 });
  w.params.aiBattle = false;
  w.params.autoReinforce = false;
  w.params.redRaids = false;
  const blue = w.tanks.find((t) => t.alive && t.team === 'blue');
  w.enterTankControl(blue.id);
  blue.turretYaw = 0.4;
  blue.barrelPitch = 0.15;

  const unreachableCases = [
    { name: 'pointBlankDeadzone', makeAim: () => ({ x: blue.x + 5, y: blue.y, z: blue.z + 1 }), expectPitch: -0.1, expectHoldYaw: true },
    { name: 'belowMinDepression', makeAim: () => ({ x: blue.x + 12, y: blue.y - 14, z: blue.z + 6 }), expectPitch: -0.1 },
    { name: 'aboveMaxElevation', makeAim: () => ({ x: blue.x + 18, y: blue.y + 35, z: blue.z + 10 }), expectPitch: 0.28 }
  ];

  for (const c of unreachableCases) {
    blue.turretYaw = 0.4;
    blue.barrelPitch = 0.15;
    worldAimSet(w, c.makeAim());
    function worldAimSet(worldRef, pt) { worldRef.tankInput.aimPoint = pt; }
    for (let i = 0; i < 240; i++) { w.step(0.05, { time: w.waveTime + 0.05, waves }); w.drainFx(); }
    let maxDYaw = 0, maxDPitch = 0;
    let prevYaw = blue.turretYaw, prevPitch = blue.barrelPitch;
    for (let i = 0; i < 120; i++) {
      w.step(0.05, { time: w.waveTime + 0.05, waves }); w.drainFx();
      maxDYaw = Math.max(maxDYaw, Math.abs(blue.turretYaw - prevYaw));
      maxDPitch = Math.max(maxDPitch, Math.abs(blue.barrelPitch - prevPitch));
      prevYaw = blue.turretYaw; prevPitch = blue.barrelPitch;
    }
    assert(maxDYaw < 1e-6 && maxDPitch < 1e-6, `${c.name}: player turret/barrel twitching (dyaw=${maxDYaw}, dpitch=${maxDPitch})`);
    assert(Math.abs(blue.barrelPitch - c.expectPitch) < 0.005, `${c.name}: expected limit pitch ${c.expectPitch}, got ${blue.barrelPitch}`);
    if (c.expectHoldYaw) assert(Math.abs(blue.turretYaw - 0.4) < 1e-4, `point-blank deadzone swung turret from initial yaw: ${blue.turretYaw}`);
    assert(w.tankAimLimit && w.tankAimLimit.length > 0, `${c.name}: expected UI limit explanation string`);

    // Firing while at limit must never launch shell at sky
    let lastShellElev = 0;
    const origSp = w.spawnProjectile;
    w.spawnProjectile = (p) => { if (p.kind === 'shell') lastShellElev = Math.atan2(p.vy, Math.hypot(p.vx, p.vz)); return origSp(p); };
    w.firePlayerTankAt(c.makeAim().x, c.makeAim().y, c.makeAim().z);
    w.spawnProjectile = origSp;
    assert(lastShellElev <= 0.29, `${c.name}: shell fired above tank max elevation: ${lastShellElev}`);
    console.log(`  [13] ${c.name} OK: settled turretYaw=${blue.turretYaw.toFixed(4)}, barrelPitch=${blue.barrelPitch.toFixed(4)} (limit ${c.expectPitch}), max per-step delta < 1e-6 rad, limit note="${w.tankAimLimit}"`);
  }
}

console.log('sim-battle ALL PASS');
