import assert from 'node:assert/strict';
import { launchBrowser } from './cdp.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(__dirname, 'artifacts');
fs.mkdirSync(outDir, { recursive: true });
const fileUrl = 'file:///' + path.join(root, 'index.html').replace(/\\/g, '/');

const s = await launchBrowser({ width: 1440, height: 900 });
const errors = [];
const external = [];
s.on((msg) => {
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push('exception: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text || '').slice(0, 500));
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    const txt = (msg.params.args || []).map((a) => a.value !== undefined ? String(a.value) : (a.description || '')).join(' ');
    errors.push('console.error: ' + txt.slice(0, 600));
  } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    errors.push('log.error: ' + msg.params.entry.text);
  } else if (msg.method === 'Network.requestWillBeSent') {
    const u = msg.params.request?.url || '';
    if (!/^(file:|data:|blob:|about:)/.test(u)) external.push(u);
  } else if (msg.method === 'Network.loadingFailed') {
    errors.push('network.loadingFailed: ' + JSON.stringify(msg.params).slice(0, 250));
  }
});

const ev = (expr) => s.evaluate(expr);
const stepSim = (seconds, dt = 1 / 30) => ev(`window.__LITTORAL_LAB__.step(${dt}, ${Math.round(seconds / dt)})`);
const state = () => ev('window.__LITTORAL_LAB__.getState()');

async function rightClickPoint(x, y) {
  await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 });
  await s.sleep(32);
  await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'right', buttons: 0, clickCount: 1 });
  await s.sleep(45);
}

async function keyDown(code, key) {
  await s.send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: key || code, windowsVirtualKeyCode: code === 'Space' ? 32 : code.charCodeAt(3) });
  await s.sleep(15);
}
async function keyUp(code, key) {
  await s.send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: key || code, windowsVirtualKeyCode: code === 'Space' ? 32 : code.charCodeAt(3) });
  await s.sleep(15);
}

try {
  await s.send('Page.navigate', { url: fileUrl });
  let ready = false;
  for (let i = 0; i < 120; i++) {
    if (await ev('Boolean(window.__LITTORAL_LAB__ && window.__LITTORAL_LAB__.ready)').catch(() => false)) { ready = true; break; }
    await s.sleep(200);
  }
  assert(ready, 'app ready');
  await ev('window.__LITTORAL_LAB__.setManualMode(true)');
  await stepSim(0.5);

  // 1. Hero framing & render budget
  {
    const st = await state();
    assert.equal(st.blueAlive, 16);
    assert.equal(st.redAlive, 20);
    assert.equal(st.carrierCount, 3);
    const pr = await ev(`(() => {
      const app = window.__LITTORAL_LAB__;
      const pts = app.getState().carriers.map(c => app.projectWorld(c.x, c.y + 20, c.z));
      return { carriers: pts, blueBase: app.projectWorld(-430, 10, 280), redFront: app.projectWorld(-338, 10, -112) };
    })()`);
    assert(pr.blueBase.visible && pr.redFront.visible, 'land battlefields visible in hero');
    assert(pr.carriers.every((p) => p.visible && p.x > 600 && p.x < 1125 && p.y > 80 && p.y < 880), 'all 3 carriers visible in open sea area of hero view');
    assert(st.renderCalls < 450, `draw calls reasonable: ${st.renderCalls}`);
    await s.screenshot(path.join(outDir, '01-hero.png'));
    console.log('  [1] hero framing & initial state OK (calls=' + st.renderCalls + ')');
  }

  // 2. One-click airstrike from all 3 carriers -> kills on land -> all recover
  {
    await s.realClick('#btnStrike');
    let st = await state();
    assert.equal(st.airstrikesCalled, 1, 'airstrike button click registered');
    await stepSim(9);
    st = await state();
    assert(st.sorties >= 3, `jets catapulted after airstrike click: sorties=${st.sorties}`);
    const launchers = st.carriers.filter((c) => c.launches > 0).length;
    assert(launchers >= 2, `multi-carrier launch: carriers that launched=${launchers}`);

    // Frame strike target area from oblique chase for visual showcase
    const tgt = await ev('window.__LITTORAL_LAB__.world.fxEvents.length >= 0 ? (() => { const logs = window.__LITTORAL_LAB__.world.logs; return true; })() : true');
    void tgt;
    await stepSim(9);
    // Aim camera near red target cluster area for action shot
    await ev(`(() => {
      const app = window.__LITTORAL_LAB__;
      // Pick first alive red tank near forward line and point camera at airborne jets if close
      const w = app.world;
      const jet = w.jets.find(j => j.y > 35 && (j.state === 'strike' || j.state === 'egress'));
      if (jet) {
        app.setCameraPose({ x: jet.x + 150, y: jet.y + 65, z: jet.z + 220 }, { x: jet.missionTargetX, y: 20, z: jet.missionTargetZ });
      }
      app.renderOnce();
    })()`);
    await s.screenshot(path.join(outDir, '02-airstrike-inbound.png'));

    await stepSim(24);
    st = await state();
    assert(st.airKills >= 2, `airstrike destroyed enemy ground targets: airKills=${st.airKills}`);
    // Explosion aftermath shot
    await ev(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      const tgtTank = w.tanks.find(t => !t.alive && t.team === 'red') || w.tanks.find(t => t.team === 'red');
      if (tgtTank) app.setCameraPose({ x: tgtTank.x + 95, y: 95, z: tgtTank.z + 135 }, { x: tgtTank.x, y: tgtTank.y + 4, z: tgtTank.z });
      app.renderOnce();
    })()`);
    await s.screenshot(path.join(outDir, '03-airstrike-aftermath.png'));

    // Wait for all strike jets to return & recover
    for (let i = 0; i < 24; i++) {
      await stepSim(5);
      const cur = await state();
      if (cur.activeJets === 0) break;
    }
    st = await state();
    assert.equal(st.activeJets, 0, `all jets recovered after strike: activeJets=${st.activeJets}`);
    assert(st.landings >= 3, `carrier landings performed: ${st.landings}`);
    assert(st.jetsRecovered >= 3, `jets recovered: ${st.jetsRecovered}`);
    console.log(`  [2] multi-carrier airstrike OK: airKills=${st.airKills}, landings=${st.landings}, recovered=${st.jetsRecovered}, redRemaining=${st.redAlive}`);
  }

  // 3. Tank mode via real button, WASD keys, turret/cannon, Tab switch single-control invariant
  {
    await ev('window.__LITTORAL_LAB__.handleAction("reset")');
    await s.realClick('[data-cam="tank"]');
    let st = await state();
    assert.equal(st.cameraMode, 'tank');
    assert(st.playerTankId, 'player tank assigned');
    assert.equal(st.playerTankCount, 1);
    const p0 = await ev(`(() => { const t = window.__LITTORAL_LAB__.world.tanks.find(t => t.id === '${st.playerTankId}'); return { x: t.x, z: t.z, h: t.heading }; })()`);
    await keyDown('KeyW', 'w');
    await stepSim(3);
    await keyUp('KeyW', 'w');
    const p1 = await ev(`(() => { const t = window.__LITTORAL_LAB__.world.tanks.find(t => t.id === '${st.playerTankId}'); return { x: t.x, z: t.z, h: t.heading }; })()`);
    const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
    assert(moved > 12, `real KeyW drove tank forward: moved ${moved.toFixed(1)}m`);
    await keyDown('KeyA', 'a');
    await stepSim(1);
    await keyUp('KeyA', 'a');
    const p2 = await ev(`(() => { const t = window.__LITTORAL_LAB__.world.tanks.find(t => t.id === '${st.playerTankId}'); return { h: t.heading }; })()`);
    assert(Math.abs(p2.h - p1.h) > 0.15, 'KeyA turned hull');

    await s.screenshot(path.join(outDir, '04-tank-chase.png'));

    const shots0 = (await ev('window.__LITTORAL_LAB__.world.stats.tankShots'));
    await ev('window.__LITTORAL_LAB__.world.tanks.find(t=>t.id===window.__LITTORAL_LAB__.world.playerTankId).cooldown = 0');
    await s.realClick('#btnFireCannon');
    await stepSim(0.4);
    const shots1 = await ev('window.__LITTORAL_LAB__.world.stats.tankShots');
    assert(shots1 > shots0, 'fire cannon button fired a shell');

    // Switch tank via button and verify camera follows NEW tank
    const prevId = (await state()).playerTankId;
    await s.realClick('[data-action="nextTank"]');
    await stepSim(0.2);
    st = await state();
    assert(st.playerTankId && st.playerTankId !== prevId, 'switched to a different tank');
    assert.equal(st.playerTankCount, 1, 'still exactly one player-controlled tank');
    const camDist = await ev(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      const t = w.tanks.find(x => x.id === '${st.playerTankId}');
      const cp = app.cameraPosition();
      return Math.hypot(cp.x - t.x, cp.z - t.z);
    })()`);
    assert(camDist < 80, `camera close to newly selected tank (${camDist.toFixed(1)}m)`);
    console.log(`  [3] tank driving & gunnery & single-tank switching OK (moved ${moved.toFixed(1)}m, shots +${shots1 - shots0})`);
  }

  // 4. Manual jet launch on CATAPULT -> camera stays on SAME jet all the way to manual flight -> fire -> return home
  {
    // Launch fresh player jet and watch explicit id from catPre onward
    await s.realClick('[data-action="launchPlayerJet"]');
    await stepSim(0.2, 1 / 60);
    let st = await state();
    assert.equal(st.cameraMode, 'jet');
    assert(st.playerJetId, 'player jet queued/tracked from catPre');
    const trackedJetId = st.playerJetId;
    let handoffOk = true;
    for (let i = 0; i < 100; i++) {
      await stepSim(0.1, 1 / 60);
      st = await state();
      if (st.playerJetId !== trackedJetId) { handoffOk = false; break; }
      if (st.playerJetState === 'player') break;
    }
    assert(handoffOk, 'playerJetId never switched to another aircraft during catapult/launch');
    st = await state();
    assert.equal(st.playerJetState, 'player', `launched jet handed to manual flight: ${st.playerJetState}`);
    assert(st.playerJetCarrierId === st.flagshipId, `launched from flagship carrier (${st.playerJetCarrierId})`);

    // Camera must be close to this exact jet (not a parked plane)
    const camNear = await ev(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      const j = w.jets.find(x => x.id === '${trackedJetId}');
      const cp = app.cameraPosition();
      return Math.hypot(cp.x - j.x, cp.y - j.y, cp.z - j.z);
    })()`);
    assert(camNear < 90, `chase camera tracks player jet closely (${camNear.toFixed(1)}m)`);

    // Cruise briefly toward coast then gentle climb for clean framing
    await stepSim(1.2);
    await keyDown('KeyW', 'w');
    await stepSim(0.65);
    await keyUp('KeyW', 'w');
    await s.screenshot(path.join(outDir, '05-jet-manual.png'));

    // Fire missile via button & Space key
    const m0 = await ev('window.__LITTORAL_LAB__.world.stats.missilesFired');
    await s.realClick('#btnFireMissile');
    await stepSim(0.5);
    await keyDown('Space', ' ');
    await stepSim(0.5);
    await keyUp('Space', ' ');
    const m1 = await ev('window.__LITTORAL_LAB__.world.stats.missilesFired');
    assert(m1 > m0, `manual AGM missiles fired (${m0} -> ${m1})`);

    // Return home via button -> fleet camera & auto wire landing
    const lands0 = (await state()).landings;
    await s.realClick('[data-action="returnJet"]');
    await ev('window.__LITTORAL_LAB__.renderOnce()');
    st = await state();
    assert.equal(st.cameraMode, 'fleet');
    assert.equal(st.playerJetId, null);
    await stepSim(120, 1 / 30);
    st = await state();
    assert(st.landings > lands0, `returned player jet trapped a wire (landings ${lands0} -> ${st.landings})`);
    assert.equal(st.activeJets, 0, 'returned jet completed recovery & despawned');
    console.log(`  [4] manual jet same-ID handoff from catapult, AGM launch and auto-landing OK`);
  }

  // 5. Command-mode real canvas selection, right-click land move, sea fleet move, right-click enemy strike, armed button
  {
    await s.realClick('[data-cam="command"]');
    await ev('window.__LITTORAL_LAB__.applyHeroCamera(); window.__LITTORAL_LAB__.renderOnce()');
    await stepSim(0.2);

    // Click a visible blue tank on canvas
    const bluePick = await ev(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      for (const t of w.tanks) {
        if (!t.alive || t.team !== 'blue') continue;
        const p = app.findUnitScreenPoint('tank', t.id);
        if (p.visible && p.x > 320 && p.x < 1100 && p.y > 80 && p.y < 860) {
          const u = app.pickUnitAtScreen(p.x, p.y);
          if (u && u.kind === 'tank' && u.id === t.id) return { id: t.id, x: p.x, y: p.y };
        }
      }
      return null;
    })()`);
    assert(bluePick, 'found a clickable blue tank on canvas');
    await s.clickPoint(bluePick.x, bluePick.y);
    let st = await state();
    assert(st.selectedTankIds.includes(bluePick.id), 'left-click on canvas selected clicked blue tank');

    // Right-click land move point (coastal plain between valley and coast, verify on land)
    const landPt = await ev(`(() => {
      const app = window.__LITTORAL_LAB__;
      let x = -300, z = 140;
      // find dry land point that projects into clear map area
      for (const [lx, lz] of [[-300,140],[-280,60],[-320,100],[-295,20],[-340,150],[-270,190],[-360,130],[-250,210]]) {
        const p = app.projectWorld(lx, 8, lz);
        const gp = app.raycastGroundAt(p.x, p.y);
        const u = app.pickUnitAtScreen(p.x, p.y);
        if (p.visible && p.x > 330 && p.x < 700 && gp && !gp.inWater && gp.y > 1.5 && !u) return { sx: p.x, sy: p.y, gx: gp.x, gz: gp.z };
      }
      return null;
    })()`);
    assert(landPt, 'found clickable land destination');
    await rightClickPoint(landPt.sx, landPt.sy);
    const orderedCount = await ev(`window.__LITTORAL_LAB__.world.tanks.filter(t => t.alive && t.team === 'blue' && t.hasOrder).length`);
    assert(orderedCount >= 1, `right-click on land issued tank move order (ordered=${orderedCount})`);

    // Right-click on sea -> fleet mode 'move'
    const seaPt = await ev(`(() => {
      const app = window.__LITTORAL_LAB__;
      for (let sx = 650; sx <= 1550; sx += 100) for (let sz = -450; sz <= 550; sz += 100) {
        const p = app.projectWorld(sx, 0, sz);
        if (p.visible && p.x > 660 && p.x < 1080 && p.y > 100 && p.y < 800) {
          const gp = app.raycastGroundAt(p.x, p.y);
          const u = app.pickUnitAtScreen(p.x, p.y);
          if (gp && gp.inWater && !u) return { sx: p.x, sy: p.y };
        }
      }
      return null;
    })()`);
    assert(seaPt, 'found clickable sea point on canvas');
    await rightClickPoint(seaPt.sx, seaPt.sy);
    st = await state();
    assert.equal(st.fleetMode, 'move', 'right-click on sea ordered fleet move');
    await s.realClick('[data-action="fleetPatrol"]');
    assert(['rejoin', 'patrol'].includes((await state()).fleetMode), 'resume fleet patrol button clicked');

    // Right-click red enemy unit if visible on canvas
    const redPick = await ev(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      for (const t of w.tanks) {
        if (!t.alive || t.team !== 'red') continue;
        const p = app.findUnitScreenPoint('tank', t.id);
        if (p.visible && p.x > 330 && p.x < 720 && p.y > 90 && p.y < 850) {
          const u = app.pickUnitAtScreen(p.x, p.y);
          if (u && u.kind === 'tank' && u.id === t.id && u.team === 'red') return { x: p.x, y: p.y };
        }
      }
      return null;
    })()`);
    if (redPick) {
      const a0 = (await state()).airstrikesCalled;
      await rightClickPoint(redPick.x, redPick.y);
      st = await state();
      assert.equal(st.airstrikesCalled, a0 + 1, 'right-click enemy tank triggered airstrike');
    }

    // Armed move button flow
    await s.realClick('[data-action="selectAllBlue"]');
    await s.realClick('[data-action="armMove"]');
    st = await state();
    assert.equal(st.armMode, 'move');
    assert.equal(await ev(`!document.getElementById('modeHint').classList.contains('hidden')`), true);
    await s.clickPoint(landPt.sx, landPt.sy);
    st = await state();
    assert.equal(st.armMode, null, 'armed move consumed on map click');

    // Reinforce button
    const b0 = (await state()).blueAlive;
    await s.realClick('[data-action="reinforceBlue"]');
    assert.equal((await state()).blueAlive, b0 + 2, 'reinforce button added 2 blue tanks');
    console.log('  [5] real canvas selection, right-click orders and armed buttons OK');
  }

  // 5b. Free camera mode: real button, keyboard fly, mouse drag look, wheel dolly, stays parked while battle moves
  {
    await s.realClick('[data-cam="command"]');
    await ev('window.__LITTORAL_LAB__.applyHeroCamera(); window.__LITTORAL_LAB__.renderOnce()');
    // Command-mode WASD pan
    const cp0 = await ev('window.__LITTORAL_LAB__.cameraPosition()');
    await keyDown('KeyW', 'w');
    await stepSim(1.0);
    await keyUp('KeyW', 'w');
    const cp1 = await ev('window.__LITTORAL_LAB__.cameraPosition()');
    assert(Math.hypot(cp1.x - cp0.x, cp1.z - cp0.z) > 40, 'WASD pans command camera freely');

    // Enter free camera via real topbar button
    await s.realClick('[data-cam="free"]');
    await ev('window.__LITTORAL_LAB__.renderOnce()');
    let st = await state();
    assert.equal(st.cameraMode, 'free');
    assert.equal(await ev('window.__LITTORAL_LAB__.world ? document.querySelector(\'[data-cam="free"]\').classList.contains("active") : false'), true);

    // Fly forward with KeyW and up with KeyE
    await keyDown('KeyW', 'w');
    await stepSim(1.5);
    await keyUp('KeyW', 'w');
    const cp2 = await ev('window.__LITTORAL_LAB__.cameraPosition()');
    assert(Math.hypot(cp2.x - cp1.x, cp2.z - cp1.z) > 60, `free camera W flies forward (${Math.hypot(cp2.x - cp1.x, cp2.z - cp1.z).toFixed(1)}m)`);
    await keyDown('KeyE', 'e');
    await stepSim(0.8);
    await keyUp('KeyE', 'e');
    const cp3 = await ev('window.__LITTORAL_LAB__.cameraPosition()');
    assert(cp3.y > cp2.y + 20, 'free camera E ascends');

    // Mouse drag rotates view without moving position much
    const yaw0 = (await state()).freeYaw;
    await s.dragPoints([{ x: 700, y: 420 }, { x: 760, y: 420 }, { x: 830, y: 440 }], 25);
    await ev('window.__LITTORAL_LAB__.step(1/60, 2)');
    const yaw1 = (await state()).freeYaw;
    assert(Math.abs(yaw1 - yaw0) > 0.2, `mouse drag rotates free camera yaw (${(yaw0 ?? 0).toFixed(3)} -> ${(yaw1 ?? 0).toFixed(3)})`);

    // Wheel dollies along view direction
    const beforeWheel = await ev('window.__LITTORAL_LAB__.cameraPosition()');
    await s.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY: -200 });
    await s.sleep(40);
    const afterWheel = await ev('window.__LITTORAL_LAB__.cameraPosition()');
    assert(Math.hypot(afterWheel.x - beforeWheel.x, afterWheel.y - beforeWheel.y, afterWheel.z - beforeWheel.z) > 10, 'mouse wheel moves free camera along view');

    // Stationary free camera stays parked while carriers cruise (no hidden follow target!)
    const park0 = await ev('window.__LITTORAL_LAB__.cameraPosition()');
    await stepSim(8);
    const park1 = await ev('window.__LITTORAL_LAB__.cameraPosition()');
    assert(Math.hypot(park1.x - park0.x, park1.z - park0.z) < 1, `free camera stays where left (drift=${Math.hypot(park1.x - park0.x, park1.z - park0.z).toFixed(3)}m)`);

    // Desktop free mode must NOT show touch drive pad
    const dpDisplay = await ev(`getComputedStyle(document.getElementById('drivePad')).display`);
    const dpCls = await ev(`document.getElementById('drivePad').className`);
    assert.equal(dpDisplay, 'none', `drive pad hidden on desktop free mode (cls=${dpCls})`);

    // Screenshot battlefield from custom free pose (clear angle above smoke line)
    await ev(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      const t = w.tanks.find(x => x.alive && x.team === 'blue') || w.tanks[0];
      app.setCameraPose({ x: t.x + 55, y: t.y + 38, z: t.z + 85 }, { x: t.x + 10, y: t.y + 3, z: t.z });
      app.setCameraMode('free');
      app.step(1/30, 2);
    })()`);
    await s.screenshot(path.join(outDir, '10-free-camera-closeup.png'));

    // F key returns to previous non-free mode
    await keyDown('KeyF', 'f');
    await keyUp('KeyF', 'f');
    assert.equal((await state()).cameraMode, 'command', 'KeyF exits free camera back to previous mode');
    st = await state();
    assert.equal(st.cameraMode, 'command');
    console.log('  [5b] free camera fly/look/dolly/park/shortcut OK');
  }

  // 6. Presets, fleet camera beauty shots, sound, photo, clean view, wireframe, reset
  {
    await s.realClick('[data-cam="fleet"]');
    await stepSim(2);
    await s.screenshot(path.join(outDir, '06-fleet-noon.png'));

    await s.realClick('[data-light="dusk"]');
    await stepSim(0.5);
    assert.equal((await state()).lightEnv, 'dusk');
    await s.screenshot(path.join(outDir, '07-fleet-dusk.png'));

    await s.realClick('[data-preset="storm"]');
    await stepSim(2);
    let st = await state();
    assert.equal(st.seaPreset, 'storm');
    assert.equal(st.lightEnv, 'storm');
    await s.screenshot(path.join(outDir, '08-fleet-storm.png'));

    await s.realClick('[data-preset="breeze"]');
    await s.realClick('[data-light="night"]');
    await stepSim(0.5);
    assert.equal((await state()).lightEnv, 'night');
    await s.screenshot(path.join(outDir, '09-fleet-night.png'));
    await s.realClick('[data-light="noon"]');
    assert.equal((await state()).lightEnv, 'noon');

    // Flagship selector
    await s.realClick('[data-flagship="CV-21"]');
    assert.equal((await state()).flagshipId, 'CV-21');

    // Sound toggle on/off
    await s.realClick('#btnSound');
    assert.equal((await state()).soundOn, true);
    await s.realClick('#btnSound');
    assert.equal((await state()).soundOn, false);

    // Photo export
    await s.realClick('#btnPhoto');
    assert((await state()).photoBytes > 20000, 'photo produced PNG dataURL');

    // Clean view toggle via button and Esc
    await s.realClick('#btnClean');
    assert.equal((await state()).cleanView, true);
    await keyDown('Escape', 'Escape');
    await keyUp('Escape', 'Escape');
    assert.equal((await state()).cleanView, false);

    // Wireframe toggles
    await s.realClick('#btnWaveWire');
    assert.equal((await state()).waveWire, true);
    await s.realClick('#btnWaveWire');
    assert.equal((await state()).waveWire, false);

    // AI battle checkbox toggle
    const ai0 = await ev('window.__LITTORAL_LAB__.world.params.aiBattle');
    await s.realClick('#toggleAI');
    assert.equal(await ev('window.__LITTORAL_LAB__.world.params.aiBattle'), !ai0);
    await s.realClick('#toggleAI');
    assert.equal(await ev('window.__LITTORAL_LAB__.world.params.aiBattle'), ai0);

    // Reset button restores initial battle
    await s.realClick('#btnReset');
    await stepSim(0.2);
    const stEnd = await state();
    assert.equal(stEnd.blueAlive, 16);
    assert.equal(stEnd.redAlive, 20);
    assert.equal(stEnd.sorties, 0);
    assert.equal(stEnd.carrierCount, 3);
    console.log('  [6] presets, flagship selector, sound, photo, clean view, wireframe, AI toggle, reset OK');
  }

  // 6b. SAM defense visual & grounding verification in browser
  {
    await ev('window.__LITTORAL_LAB__.resetBattle()');
    await ev(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      // Strike nearby tank cluster (-338, -112) ~126m from SAM site 1 so jets pass right through its 680m land envelope without bombing SAM itself
      w.callAirstrike(-338, -112, 4);
    })()`);
    let inFlightSams = 0;
    for (let i = 0; i < 60; i++) {
      await stepSim(0.5, 1 / 60);
      inFlightSams = await ev(`window.__LITTORAL_LAB__.world.projectiles.filter(p => p.kind === 'sam').length`);
      const st = await state();
      if (st.samLaunched >= 2 && inFlightSams >= 2) break;
    }
    const aaSt = await state();
    assert(aaSt.samLaunched >= 1, `browser SAM missiles launched in response to real strike jets: ${aaSt.samLaunched}`);
    assert.equal(await ev(`(window.__LITTORAL_LAB__.world._fxCounts.flak || 0) + (window.__LITTORAL_LAB__.world._fxCounts.flakTracer || 0)`), 0, 'legacy fake flak events zero in browser');

    // Position camera to see launcher, missile smoke arcs and jets in sky together
    await ev(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      const s = w.structures.find(x => x.alive && x.kind === 'aa' && x.name.includes('导弹')) || w.structures.find(x => x.kind === 'aa');
      const sams = w.projectiles.filter(p => p.kind === 'sam');
      let cx = s.x + 40, cy = 120, cz = s.z + 40;
      if (sams.length) {
        cx = sams.reduce((a, p) => a + p.x, 0) / sams.length;
        cy = sams.reduce((a, p) => a + p.y, 0) / sams.length;
        cz = sams.reduce((a, p) => a + p.z, 0) / sams.length;
      }
      app.setCameraPose({ x: s.x + 190, y: 55, z: s.z + 240 }, { x: (s.x + cx) * 0.5, y: (s.y + cy) * 0.5 + 15, z: (s.z + cz) * 0.5 });
      app.step(1 / 60, 3);
    })()`);
    await s.screenshot(path.join(outDir, '11-sam-real-missiles.png'));
    console.log('  [6b] browser real SAM launch & zero legacy fake flak OK (samLaunched=' + aaSt.samLaunched + ')');
  }

  // 6c. Blue air defense real gameplay: shoots down red raiders, CIWS intercepts shells, zero friendly fire on blue jets
  {
    await ev('window.__LITTORAL_LAB__.resetBattle()');
    await ev('window.__LITTORAL_LAB__.setBlueAirDefense(true); window.__LITTORAL_LAB__.setRedRaids(true);');
    await stepSim(110, 1 / 30);
    let st = await state();
    assert(st.redRaidersShotDown >= 2, `blue air defense shot down incoming raiders in browser (${st.redRaidersShotDown})`);
    assert(st.interceptedProjectiles >= 1, `carrier CIWS intercepted incoming shells (${st.interceptedProjectiles})`);
    assert.equal(st.friendlyFireJetDamage, 0, 'zero friendly fire damage to aircraft from blue AA');
    await ev('window.__LITTORAL_LAB__.renderOnce()');
    const adText = await ev(`document.getElementById('airDefStatus').textContent`);
    assert(adText.includes(`击落敌机 ${st.redRaidersShotDown}`), `scoreboard air defense line updated: ${adText}`);

    // Real checkbox toggles work
    await ev(`document.getElementById('toggleBlueAA').scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await s.sleep(40);
    await s.realClick('#toggleBlueAA');
    assert.equal(await ev('window.__LITTORAL_LAB__.world.params.blueAirDefense'), false, 'toggleBlueAA checkbox turns blue AA off');
    await s.realClick('#toggleBlueAA');
    assert.equal(await ev('window.__LITTORAL_LAB__.world.params.blueAirDefense'), true, 'toggleBlueAA checkbox turns blue AA back on');

    // Screenshot mid-intercept frame with red raider and blue SAM/missile both visible in view
    let captured = false;
    await ev(`(() => {
      const app = window.__LITTORAL_LAB__;
      app.setCameraPose({ x: -80, y: 130, z: 520 }, { x: -340, y: 210, z: -40 });
      app.setCameraMode('free');
    })()`);
    for (let i = 0; i < 400; i++) {
      await stepSim(0.25, 1 / 30);
      const ok = await ev(`(() => {
        const app = window.__LITTORAL_LAB__, w = app.world;
        const rj = w.jets.find(j => j.team === 'red' && j.y > 20);
        const bsam = w.projectiles.find(p => p.kind === 'sam' && p.team === 'blue');
        if (!rj || !bsam) return false;
        const pr = app.projectWorld(rj.x, rj.y, rj.z);
        const ps = app.projectWorld(bsam.x, bsam.y, bsam.z);
        return pr.visible && ps.visible && pr.x > 320 && pr.x < 1120 && pr.y > 80 && pr.y < 860 && ps.x > 320 && ps.x < 1120 && ps.y > 80 && ps.y < 860;
      })()`);
      if (ok) {
        await s.screenshot(path.join(outDir, '14-blue-air-defense.png'));
        captured = true;
        break;
      }
    }
    assert(captured, 'captured blue SAM intercepting red raider in viewport');
    console.log(`  [6c] blue air defense browser OK: shotDown=${st.redRaidersShotDown}, CIWS intercepted=${st.interceptedProjectiles}, friendlyFireJetDamage=0, UI="${adText}"`);
  }

  assert.equal(external.length, 0, 'zero external network requests: ' + external.join(','));
  assert.equal(errors.length, 0, 'zero runtime/console errors:\n' + errors.slice(0, 8).join('\n'));
  console.log('DESKTOP QA ALL PASS — 0 errors, 0 external requests');
} finally {
  await s.close();
}
