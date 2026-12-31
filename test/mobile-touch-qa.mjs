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

const PROFILES = [
  {
    name: 'Android Chrome',
    ua: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
  },
  {
    name: 'HarmonyOS ArkWeb',
    ua: 'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 ArkWeb/4.1'
  }
];

async function runProfile(profile) {
  const s = await launchBrowser({ width: 390, height: 844 });
  const errors = [];
  const external = [];
  s.on((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('exception: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text || '').slice(0, 400));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push('console.error: ' + (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400));
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push('log.error: ' + msg.params.entry.text);
    } else if (msg.method === 'Network.requestWillBeSent') {
      const u = msg.params.request?.url || '';
      if (!/^(file:|data:|blob:|about:)/.test(u)) external.push(u);
    }
  });

  const ev = (expr) => s.evaluate(expr);

  async function touchTap(x, y) {
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }] });
    await s.sleep(34);
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await s.sleep(65);
  }

  async function findClickablePoint(selector) {
    await ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el) el.scrollIntoView({ block: 'center', behavior: 'instant' }); return true; })()`);
    await s.sleep(80);
    const pt = await ev(`(() => {
      const sel = ${JSON.stringify(selector)};
      const el = document.querySelector(sel);
      if (!el) return { error: 'missing' };
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return { error: 'hidden', display: cs.display };
      const r = el.getBoundingClientRect();
      for (const fy of [0.5, 0.35, 0.65]) for (const fx of [0.5, 0.3, 0.7]) {
        const x = r.left + r.width * fx, y = r.top + r.height * fy;
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
        const hit = document.elementFromPoint(x, y);
        if (hit && (hit === el || el.contains(hit))) return { x, y };
      }
      return { error: 'blocked', rect: { l: r.left, t: r.top, w: r.width, h: r.height }, hit: document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.tagName };
    })()`);
    if (!pt || pt.error) throw new Error(`${profile.name} touch target not clickable ${selector}: ${JSON.stringify(pt)}`);
    return pt;
  }

  async function touchTapSelector(selector) {
    const pt = await findClickablePoint(selector);
    await touchTap(pt.x, pt.y);
  }

  try {
    await s.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await s.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await s.send('Emulation.setUserAgentOverride', { userAgent: profile.ua });
    await s.send('Page.navigate', { url: fileUrl });

    let ready = false;
    for (let i = 0; i < 120; i++) {
      if (await ev('Boolean(window.__LITTORAL_LAB__ && window.__LITTORAL_LAB__.ready)').catch(() => false)) { ready = true; break; }
      await s.sleep(200);
    }
    assert(ready, `${profile.name}: app ready`);
    await ev('window.__LITTORAL_LAB__.setManualMode(true)');
    await ev('window.__LITTORAL_LAB__.step(1/30, 3)');

    // 1. Responsive layout defaults & overlap-free topbar / touchbar
    const layout = await ev(`(() => {
      const visibleBtns = (rootSel) => [...document.querySelectorAll(rootSel + ' button')].filter(b => getComputedStyle(b).display !== 'none' && b.getBoundingClientRect().width > 0).map(b => {
        const r = b.getBoundingClientRect();
        return { label: b.textContent.trim(), l: r.left, t: r.top, r: r.right, b: r.bottom };
      });
      const overlapCount = (arr) => {
        let n = 0;
        for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
          const a = arr[i], c = arr[j];
          const ox = Math.min(a.r, c.r) - Math.max(a.l, c.l);
          const oy = Math.min(a.b, c.b) - Math.max(a.t, c.t);
          if (ox > 1 && oy > 1) n++;
        }
        return n;
      };
      const topBtns = visibleBtns('#topbar');
      const tbBtns = visibleBtns('#touchBar');
      return {
        leftDisplay: getComputedStyle(document.getElementById('leftPanel')).display,
        rightDisplay: getComputedStyle(document.getElementById('rightPanel')).display,
        touchBarDisplay: getComputedStyle(document.getElementById('touchBar')).display,
        topOverlap: overlapCount(topBtns),
        tbOverlap: overlapCount(tbBtns),
        topInBounds: topBtns.every(b => b.l >= -1 && b.r <= innerWidth + 1 && b.t >= -1 && b.b <= innerHeight),
        tbInBounds: tbBtns.every(b => b.l >= -1 && b.r <= innerWidth + 1 && b.b <= innerHeight + 1),
        topBtns, tbBtns,
        isCoarse: matchMedia('(pointer: coarse)').matches
      };
    })()`);
    assert.equal(layout.leftDisplay, 'none', `${profile.name}: left panel collapsed by default on mobile`);
    assert.equal(layout.rightDisplay, 'none');
    assert.notEqual(layout.touchBarDisplay, 'none', 'touch quick bar visible');
    assert.equal(layout.topOverlap, 0, `topbar buttons do not overlap: ${JSON.stringify(layout.topBtns)}`);
    assert.equal(layout.tbOverlap, 0);
    assert(layout.topInBounds, 'topbar buttons all inside viewport');
    assert(layout.tbInBounds, 'touchbar buttons inside viewport');
    // Note: mode-bar is horizontally scrollable so allow individual buttons off scroll view, but check non-overlap passed
    console.log(`  [${profile.name}] 1 responsive layout & non-overlap OK (coarse=${layout.isCoarse})`);

    // 2. Portrait hero camera shows both land blue base and at least 2 carriers
    const proj = await ev(`(() => {
      const app = window.__LITTORAL_LAB__;
      app.applyHeroCamera(); app.renderOnce();
      const st = app.getState();
      return { blue: app.projectWorld(-430, 10, 280), red: app.projectWorld(-338, 10, -112), cvs: st.carriers.map(c => app.projectWorld(c.x, c.y + 20, c.z)) };
    })()`);
    assert(proj.blue.visible && proj.blue.x > 0 && proj.blue.x < 390, `portrait hero blue base on screen: ${JSON.stringify(proj.blue)}`);
    assert(proj.cvs.filter((p) => p.visible).length >= 2, `portrait hero at least 2 carriers visible: ${JSON.stringify(proj.cvs)}`);
    await s.screenshot(path.join(outDir, `m-${profile.name.split(' ')[0].toLowerCase()}-hero.png`));

    // 3. Touch open drawer & tap Strike button via touch
    await touchTapSelector('#btnPanelToggle');
    assert.equal(await ev(`document.body.classList.contains('panel-open')`), true, 'panel-open after touch on 面板');
    assert.notEqual(await ev(`getComputedStyle(document.getElementById('leftPanel')).display`), 'none');

    const a0 = (await ev('window.__LITTORAL_LAB__.getState()')).airstrikesCalled;
    await touchTapSelector('#btnStrike');
    assert.equal((await ev('window.__LITTORAL_LAB__.getState()')).airstrikesCalled, a0 + 1, 'touch tap on 呼叫舰载机空袭 triggered strike');

    // 4. Slider direction-intent lock via real touch
    await ev(`document.getElementById('sliderFleetKn').scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await s.sleep(80);
    const srPt = await findClickablePoint('#sliderFleetKn');
    const sr = await ev(`(() => { const r = document.getElementById('sliderFleetKn').getBoundingClientRect(); return { x: ${srPt.x}, y: r.top + r.height / 2, val: Number(document.getElementById('sliderFleetKn').value) }; })()`);
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sr.x, y: sr.y, id: 2, radiusX: 3, radiusY: 3, force: 1 }] });
    await s.sleep(30);
    const valAfterDown = await ev(`Number(document.getElementById('sliderFleetKn').value)`);
    assert.equal(valAfterDown, sr.val, 'slider value does NOT jump on finger touchdown');
    // Horizontal slide right -> value increases
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: sr.x + 48, y: sr.y + 2, id: 2, radiusX: 3, radiusY: 3, force: 1 }] });
    await s.sleep(30);
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: sr.x + 56, y: sr.y + 2, id: 2, radiusX: 3, radiusY: 3, force: 1 }] });
    await s.sleep(30);
    const valAfterX = await ev(`Number(document.getElementById('sliderFleetKn').value)`);
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await s.sleep(40);
    assert(valAfterX > sr.val, `horizontal touch slide increased slider value (${sr.val} -> ${valAfterX})`);
    // Vertical slide -> value unchanged
    const sr2 = await ev(`(() => { const r = document.getElementById('sliderFleetKn').getBoundingClientRect(); return { x: r.left + r.width * 0.3, y: r.top + r.height / 2, val: Number(document.getElementById('sliderFleetKn').value) }; })()`);
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: sr2.x, y: sr2.y, id: 3, radiusX: 3, radiusY: 3, force: 1 }] });
    await s.sleep(20);
    await s.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: sr2.x + 3, y: sr2.y - 38, id: 3, radiusX: 3, radiusY: 3, force: 1 }] });
    await s.sleep(30);
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await s.sleep(40);
    assert.equal(await ev(`Number(document.getElementById('sliderFleetKn').value)`), sr2.val, 'vertical touch drag on slider does not change value');
    // Reset fleet kn to 14 for clean sim
    await ev(`document.getElementById('sliderFleetKn').value = 14; document.getElementById('sliderFleetKn').dispatchEvent(new Event('input'))`);
    console.log(`  [${profile.name}] 2 portrait framing, touch drawer, touch airstrike, slider intent lock OK`);

    // Close panel via touch
    await touchTapSelector('#btnPanelToggle');
    assert.equal(await ev(`document.body.classList.contains('panel-open')`), false);

    // 5. TouchBar quick airstrike -> cycle mode to tank -> hold drive pad W -> fire cannon -> screenshot
    const a1 = (await ev('window.__LITTORAL_LAB__.getState()')).airstrikesCalled;
    await touchTapSelector('#tbPrimary');
    assert.equal((await ev('window.__LITTORAL_LAB__.getState()')).airstrikesCalled, a1 + 1, 'touchBar quick strike fired');

    await touchTapSelector('#btnMobileCam'); // command -> tank
    await ev('window.__LITTORAL_LAB__.step(1/30, 3)');
    let st = await ev('window.__LITTORAL_LAB__.getState()');
    assert.equal(st.cameraMode, 'tank');
    assert(st.playerTankId);
    assert.equal(await ev(`getComputedStyle(document.getElementById('drivePad')).display`), 'grid', 'drive pad shown on mobile tank mode');
    assert.equal(await ev(`document.getElementById('tbPrimary').textContent.trim()`), '开炮');

    const p0 = await ev(`(() => { const t = window.__LITTORAL_LAB__.world.tanks.find(x => x.id === '${st.playerTankId}'); return { x: t.x, z: t.z }; })()`);
    const wPt = await findClickablePoint('#drivePad [data-key="KeyW"]');
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: wPt.x, y: wPt.y, id: 4, radiusX: 5, radiusY: 5, force: 1 }] });
    await s.sleep(40);
    await ev('window.__LITTORAL_LAB__.step(1/30, 60)'); // 2s while finger held
    const wPressedClass = await ev(`document.querySelector('#drivePad [data-key="KeyW"]').classList.contains('pressed')`);
    const p1 = await ev(`(() => { const t = window.__LITTORAL_LAB__.world.tanks.find(x => x.id === '${st.playerTankId}'); return { x: t.x, z: t.z }; })()`);
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await s.sleep(40);
    const wPressedAfter = await ev(`document.querySelector('#drivePad [data-key="KeyW"]').classList.contains('pressed')`);
    assert(wPressedClass, 'drive pad W button showed pressed state during touch hold');
    assert(!wPressedAfter, 'drive pad W released after touchEnd');
    assert(Math.hypot(p1.x - p0.x, p1.z - p0.z) > 6, 'tank drove under virtual W hold');

    const shots0 = await ev('window.__LITTORAL_LAB__.world.stats.tankShots');
    await ev('window.__LITTORAL_LAB__.world.tanks.find(x => x.id === window.__LITTORAL_LAB__.world.playerTankId).cooldown = 0');
    await touchTapSelector('#tbPrimary'); // 开炮
    await ev('window.__LITTORAL_LAB__.step(1/30, 10)');
    assert((await ev('window.__LITTORAL_LAB__.world.stats.tankShots')) > shots0, 'touchBar 开炮 fired cannon');
    await s.screenshot(path.join(outDir, `m-${profile.name.split(' ')[0].toLowerCase()}-tank.png`));

    // 6. Cycle to jet via touch 视角 -> touch missile fire -> screenshot
    await touchTapSelector('#btnMobileCam'); // tank -> jet
    // Step until player jet is airborne under manual control
    for (let i = 0; i < 60; i++) {
      await ev('window.__LITTORAL_LAB__.step(0.2, 2)');
      st = await ev('window.__LITTORAL_LAB__.getState()');
      if (st.playerJetState === 'player') break;
    }
    st = await ev('window.__LITTORAL_LAB__.getState()');
    assert.equal(st.cameraMode, 'jet');
    assert(st.playerJetId, 'player jet exists in mobile jet mode');
    assert.equal(st.playerJetState, 'player', 'mobile jet reached manual flight after catapult');
    await ev('window.__LITTORAL_LAB__.step(0.1, 10)');
    assert.equal(await ev(`document.getElementById('tbPrimary').textContent.trim()`), '导弹');
    const m0 = await ev('window.__LITTORAL_LAB__.world.stats.missilesFired');
    await touchTapSelector('#tbPrimary');
    await ev('window.__LITTORAL_LAB__.step(0.1, 4)');
    assert((await ev('window.__LITTORAL_LAB__.world.stats.missilesFired')) > m0, 'mobile touch 导弹 fired AGM missile');
    await s.screenshot(path.join(outDir, `m-${profile.name.split(' ')[0].toLowerCase()}-jet.png`));

    // 7. Minimap touch navigation (cycle now includes free mode at end)
    await touchTapSelector('#btnMobileCam'); // jet -> fleet
    await touchTapSelector('#btnMobileCam'); // fleet -> free
    assert.equal((await ev('window.__LITTORAL_LAB__.getState()')).cameraMode, 'free', 'mobile cycle reaches free camera');

    // 7a. Mobile free camera via touch: drive pad 升 raises camera, 全景 returns to command hero
    await ev('window.__LITTORAL_LAB__.step(1/30, 3)');
    assert.equal(await ev(`getComputedStyle(document.getElementById('drivePad')).display`), 'grid', 'free camera shows touch drive pad on mobile');
    const ey0 = await ev('window.__LITTORAL_LAB__.cameraPosition().y');
    const eBtn = await findClickablePoint('#drivePad [data-key="KeyE"]');
    await s.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: eBtn.x, y: eBtn.y, id: 6, radiusX: 4, radiusY: 4, force: 1 }] });
    await s.sleep(30);
    await ev('window.__LITTORAL_LAB__.step(1/30, 30)');
    await s.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await s.sleep(40);
    const ey1 = await ev('window.__LITTORAL_LAB__.cameraPosition().y');
    assert(ey1 - ey0 > 20, `mobile touch 升 button raised free camera (${ey0.toFixed(1)} -> ${ey1.toFixed(1)})`);
    await touchTapSelector('#tbSecondary'); // 全景 -> command hero
    assert.equal((await ev('window.__LITTORAL_LAB__.getState()')).cameraMode, 'command', 'touch 全景 returned to command view');
    await touchTapSelector('#btnPanelToggle'); // open panels so minimap visible
    await s.sleep(60);
    const mmBox = await ev(`(() => {
      const c = document.getElementById('minimap');
      c.scrollIntoView({ block: 'center', behavior: 'instant' });
      return true;
    })()`);
    assert(mmBox);
    await s.sleep(80);
    const mmPt = await ev(`(() => {
      const r = document.getElementById('minimap').getBoundingClientRect();
      const x = r.left + r.width * 0.5, y = r.top + r.height * 0.5;
      const hit = document.elementFromPoint(x, y);
      return { x, y, isMap: hit && hit.id === 'minimap' };
    })()`);
    if (mmPt.isMap) {
      const t0 = await ev('window.__LITTORAL_LAB__.cameraPosition()');
      await touchTap(mmPt.x, mmPt.y);
      await ev('window.__LITTORAL_LAB__.renderOnce()');
      const t1 = await ev('window.__LITTORAL_LAB__.cameraPosition()');
      assert(Math.hypot(t1.targetX - t0.targetX, t1.targetZ - t0.targetZ) > 50, 'touch tap on minimap jumped command camera focus');
    }
    await touchTapSelector('#btnPanelToggle'); // close panels

    assert.equal(external.length, 0, `${profile.name}: zero external requests`);
    assert.equal(errors.length, 0, `${profile.name}: zero errors:\n${errors.join('\n')}`);
    console.log(`${profile.name} MOBILE TOUCH QA PASS — 0 errors, 0 external requests`);
  } finally {
    await s.close();
  }
}

for (const p of PROFILES) {
  await runProfile(p);
}
