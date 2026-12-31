import assert from 'node:assert/strict';
import { launchBrowser } from './cdp.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(__dirname, 'artifacts');
fs.mkdirSync(outDir, { recursive: true });
const s = await launchBrowser({ width: 1440, height: 900 });
const errors = [];
s.on((m) => {
  if (m.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(m.params.exceptionDetails).slice(0, 300));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push('console.error');
});

try {
  await s.send('Page.navigate', { url: 'file:///' + path.join(root, 'index.html').replace(/\\/g, '/') });
  for (let i = 0; i < 100; i++) {
    if (await s.evaluate('Boolean(window.__LITTORAL_LAB__ && window.__LITTORAL_LAB__.ready)').catch(() => false)) break;
    await s.sleep(200);
  }
  await s.evaluate('window.__LITTORAL_LAB__.setManualMode(true)');

  // Keep a controllable blue jet orbiting low over SAM site 1 and flak gun site 3 so AA engages continuously
  await s.evaluate(`(() => {
    const app = window.__LITTORAL_LAB__, w = app.world;
    w.callAirstrike(-282, -225, 1, { rapid: true });
  })()`);
  // Step until jet airborne
  for (let i = 0; i < 120; i++) {
    await s.evaluate('window.__LITTORAL_LAB__.step(0.1, 1)');
    const st = await s.evaluate('window.__LITTORAL_LAB__.getState()');
    if (st.playerJetState === 'player' || st.sorties > 0) break;
  }
  // Hand over flying jet and keep it flying slow circles inside AA belt via explicit player control
  await s.evaluate(`(() => {
    const app = window.__LITTORAL_LAB__, w = app.world;
    const j = w.jets.find(x => x.y > 30) || w.jets[0];
    if (j) app.world.enterJetControl(j.id);
  })()`);

  // Position camera fixed near SAM/flak belt with wide view of sky at 150-320m altitude
  await s.evaluate(`(() => {
    const app = window.__LITTORAL_LAB__;
    app.setCameraPose({ x: 80, y: 110, z: 120 }, { x: -290, y: 185, z: -140 });
    app.setCameraMode('free');
  })()`);

  await s.evaluate(`(() => {
    const w = window.__LITTORAL_LAB__.world;
    const ofx = w.fx.bind(w);
    window.__lastBurst = null;
    w.fx = (ev) => { if (ev.type === 'aaAirburst') window.__lastBurst = { x: ev.x, y: ev.y, z: ev.z, t: w.time, kind: ev.kindLabel, jetDist: ev.jetDist }; return ofx(ev); };
  })()`);

  let capturedSam = false, capturedFlak = false;
  for (let i = 0; i < 500; i++) {
    await s.evaluate(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      const j = w.jets.find(x => x.id === w.playerJetId);
      if (j) {
        // Gentle figure-eight over AA sites (-282,-225) and (-305,165)
        const phase = w.time * 0.35;
        const tx = -285 + Math.sin(phase) * 120, tz = -40 + Math.sin(phase * 0.5) * 230;
        const desiredH = Math.atan2(tx - j.x, tz - j.z);
        let diff = desiredH - j.heading;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        w.jetInput.turn = Math.max(-1, Math.min(1, diff * 2.2));
        w.jetInput.pitch = Math.max(-0.4, Math.min(0.4, (210 - j.y) * 0.02));
        j.playerThrottle = 0.42;
      } else {
        w.callAirstrike(-282, -225, 1, { rapid: true });
        // retake nearest flying jet next step
      }
      if (!j) {
        const cand = w.jets.find(x => x.state === 'strike' && x.y > 30);
        if (cand) w.enterJetControl(cand.id);
      }
      app.step(0.1, 1);
    })()`);

    const shot = await s.evaluate(`(() => {
      const app = window.__LITTORAL_LAB__, w = app.world;
      const sams = w.projectiles.filter(p => p.kind === 'sam');
      const aaShells = w.projectiles.filter(p => p.kind === 'aaShell');
      const j = w.jets.find(x => x.id === w.playerJetId);
      if (!j) return { samOk: false, flakOk: false };
      const jp = app.projectWorld(j.x, j.y, j.z);
      const samVis = sams.filter(p => { const q = app.projectWorld(p.x, p.y, p.z); return q.visible && q.x > 320 && q.x < 1100 && q.y > 90 && q.y < 820; });
      const shellVis = aaShells.filter(p => { const q = app.projectWorld(p.x, p.y, p.z); return q.visible && q.x > 320 && q.x < 1100 && q.y > 90 && q.y < 820; });
      const lb = window.__lastBurst;
      let burstVis = false, burstJetDistScreen = null;
      if (lb && w.time - lb.t < 0.3) {
        const bp = app.projectWorld(lb.x, lb.y, lb.z);
        burstVis = bp.visible && bp.x > 330 && bp.x < 1100 && bp.y > 90 && bp.y < 820;
        burstJetDistScreen = Math.hypot(bp.x - jp.x, bp.y - jp.y);
      }
      return {
        samOk: samVis.length >= 1 && jp.visible && jp.x > 330 && jp.x < 1100 && jp.y > 90 && jp.y < 820,
        flakOk: Boolean(burstVis && lb && lb.kind === 'flak' && burstJetDistScreen !== null && burstJetDistScreen < 140),
        samCount: sams.length, shellCount: aaShells.length, samLaunched: w.stats.samLaunched, burstJetDistScreen
      };
    })()`);
    if (!capturedSam && shot.samOk) {
      await s.screenshot(path.join(outDir, '12-sam-inflight.png'));
      capturedSam = true;
      console.log('captured SAM in flight shot:', JSON.stringify(shot));
    }
    if (!capturedFlak && shot.flakOk) {
      await s.screenshot(path.join(outDir, '13-flak-tracers.png'));
      capturedFlak = true;
      console.log('captured flak tracer shot:', JSON.stringify(shot));
    }
    if (capturedSam && capturedFlak) break;
  }

  console.log('captured flags:', { capturedSam, capturedFlak }, 'errors:', errors.length);
  assert.equal(errors.length, 0, 'zero runtime errors');
  assert(capturedSam, 'captured a frame with real SAM missile AND target jet both visible in viewport');
  assert(capturedFlak, 'captured a frame with flak shells in flight AND target jet in viewport');
} finally {
  await s.close();
}
