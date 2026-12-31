import * as THREE from 'three';

const MODE_CN = {
  command: '战略指挥', tank: '坦克驾驶', jet: '舰载机驾驶', fleet: '舰队跟拍'
};

const JET_STATE_CN = {
  catPre: '弹射准备', catRun: '蒸汽弹射中', strike: '对地突击中', egress: '脱离空域中',
  loiter: '绕舰盘旋', return: '返航进近中', deckRoll: '阻拦滑跑', landed: '甲板停稳', player: '手动驾驶中'
};

const FLEET_MODE_CN = { patrol: '编队巡航', move: '编队转进', anchor: '锚泊待机', rejoin: '归队汇合' };

export function createUIRenderer({ onLog }) {
  void onLog;
  const $ = (id) => document.getElementById(id);
  const labelsLayer = $('labelsLayer');
  const pool = [];
  for (let i = 0; i < 40; i++) {
    const d = document.createElement('div');
    d.className = 'unit-label';
    d.style.display = 'none';
    d._lastHtml = '';
    labelsLayer.appendChild(d);
    pool.push(d);
  }

  let toastTimer = null;
  function showToast(text, ms = 2400) {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), ms);
  }

  function appendLog(entry) {
    const box = $('battleLog');
    const d = document.createElement('div');
    d.className = `log-item ${entry.tone || 'info'}`;
    d.textContent = entry.text;
    box.appendChild(d);
    while (box.children.length > 24) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }

  const tmpV = new THREE.Vector3();
  let lastLogCountRendered = -1;

  function clearLog() {
    const box = $('battleLog');
    box.innerHTML = '';
    box.dataset.lastLogId = '0';
    lastLogCountRendered = -1;
  }

  function updateUI(ctx) {
    const {
      world, camera, cameraMode, selectedTankIds, selectedEnemyKey, showHp,
      hoveredUnit, strikeSize, cleanView, renderStats
    } = ctx;

    // Mode buttons
    document.querySelectorAll('[data-cam]').forEach((b) => b.classList.toggle('active', b.dataset.cam === cameraMode));

    // Scoreboard
    const counts = world.aliveCounts();
    $('scBlue').textContent = String(counts.blue);
    $('scRed').textContent = String(counts.red);
    $('scAirKills').textContent = String(world.stats.airKills);
    $('scSorties').textContent = String(world.stats.sorties);
    const airborne = world.jets.filter((j) => j.y > 30 && j.state !== 'catPre' && j.state !== 'catRun' && j.state !== 'deckRoll' && j.state !== 'landed').length;
    $('scAirborne').textContent = String(airborne);
    $('scLandings').textContent = String(world.stats.landings);
    $('scRedLost').textContent = String(world.stats.redLost);
    $('scBlueLost').textContent = String(world.stats.blueLost);
    $('fleetStatus').textContent = `编队：${FLEET_MODE_CN[world.fleet.mode] || world.fleet.mode} · 平均航速 ${(world.carriers.reduce((s, c) => s + c.speedKn, 0) / world.carriers.length).toFixed(1)} kn`;
    const adEl = $('airDefStatus');
    const activeRaiders = world.jets.filter((j) => j.team === 'red' && j.hp > 0).length;
    if (adEl) adEl.textContent = `蓝军防空：击落敌机 ${world.stats.redRaidersShotDown || 0} 架 · 拦截弹药 ${world.stats.interceptedProjectiles || 0} 枚` + (activeRaiders ? ` · 当前来犯 ${activeRaiders} 架` : '');

    // Selection summary
    const selTanks = world.tanks.filter((t) => t.alive && selectedTankIds.includes(t.id));
    let selText = '';
    if (selectedEnemyKey) {
      const info = world.getTargetInfo(selectedEnemyKey);
      if (info && info.alive) {
        const ref = info.ref;
        selText = `目标锁定：${ref.name || ref.code} · 耐久 ${Math.ceil(ref.hp)}/${ref.maxHp} · 可点「呼叫舰载机空袭」打击`;
      } else selText = `已选 ${selTanks.length} 辆蓝军坦克`;
    } else if (selTanks.length) {
      selText = `已选 ${selTanks.length} 辆蓝军坦克 · 右键陆地机动 / 右键海面航母转进 / 右键敌军空袭`;
    } else {
      selText = `左键点选蓝军坦克；右键陆地机动、右键敌军空袭、右键海面航母转进。当前空袭编队 ${strikeSize} 机`;
    }
    $('selInfo').textContent = selText;

    // Tank card
    const pTank = world.playerTankId ? world.tanks.find((t) => t.id === world.playerTankId) : null;
    if (pTank && pTank.alive) {
      $('tankCode').textContent = `${pTank.code} ${pTank.name}`;
      $('tankKills').textContent = `击毁 ${pTank.kills}`;
      $('tankHpBar').style.width = `${Math.max(0, (pTank.hp / pTank.maxHp) * 100)}%`;
      const cd = pTank.cooldown > 0.05 ? `装填 ${pTank.cooldown.toFixed(1)}s` : '主炮就绪';
      $('tankStatus').textContent = `车速 ${Math.abs(pTank.speed * 3.6).toFixed(0)} km/h · ${cd} · 位置 (${pTank.x.toFixed(0)}, ${pTank.z.toFixed(0)})` + (world.tankAimLimit ? ` · ${world.tankAimLimit}` : '');
    } else {
      $('tankCode').textContent = '未接管';
      $('tankKills').textContent = '击毁 0';
      $('tankStatus').textContent = '点「坦克驾驶」自动接管一辆蓝军坦克';
    }

    // Jet card
    const pJet = world.playerJetId ? world.jets.find((j) => j.id === world.playerJetId) : null;
    if (pJet) {
      $('jetCode').textContent = `海隼-31（${pJet.code}）`;
      $('jetState').textContent = JET_STATE_CN[pJet.state] || pJet.state;
      $('jetTelem').textContent = `速度 ${(pJet.speed * 1.944).toFixed(0)} kn · 高度 ${Math.max(0, pJet.y).toFixed(0)} m · 挂载 ${pJet.weaponsLeft} · 耐久 ${Math.max(0, Math.round(pJet.hp))}%`;
      $('sliderThrottle').value = String(Math.round((pJet.playerThrottle ?? 0.58) * 100));
      $('outThrottle').textContent = `${Math.round((pJet.playerThrottle ?? 0.58) * 100)}%`;
    } else {
      $('jetCode').textContent = '未接管';
      $('jetState').textContent = '待机';
      $('jetTelem').textContent = '可点「接管在空战机」或「弹射新机驾驶」';
    }

    $('jetReticle').classList.toggle('hidden', cameraMode !== 'jet' || cleanView);
    $('touchBar').classList.toggle('hidden', cleanView);

    // Touch bar labels by mode
    const tbP = $('tbPrimary'), tbS = $('tbSecondary');
    tbP.classList.toggle('touch-danger', cameraMode === 'tank' || cameraMode === 'jet');
    tbP.classList.toggle('touch-primary', cameraMode === 'command' || cameraMode === 'fleet');
    if (cameraMode === 'command') { tbP.textContent = '空袭'; tbS.textContent = '全选'; }
    else if (cameraMode === 'tank') { tbP.textContent = '开炮'; tbS.textContent = '换车'; }
    else if (cameraMode === 'jet') { tbP.textContent = '导弹'; tbS.textContent = '返航'; }
    else if (cameraMode === 'free') { tbP.textContent = '空袭'; tbS.textContent = '全景'; }
    else { tbP.textContent = '空袭'; tbS.textContent = '换舰'; }
    const fhb = $('freeHintBar');
    if (fhb) fhb.classList.toggle('hidden', cameraMode !== 'free' || cleanView);
    document.body.classList.toggle('free-cam', cameraMode === 'free');

    // Render log items that UI may not have received via callback (e.g. manual step resets)
    if (world._logsTotal !== lastLogCountRendered) {
      // Sync tail if missing entries (appendLog via onLog handles live ones; here reconcile by last id)
      const box = $('battleLog');
      const lastDomId = Number(box.dataset.lastLogId || 0);
      for (const entry of world.logs) {
        if (entry.id > lastDomId) {
          appendLog(entry);
          box.dataset.lastLogId = String(entry.id);
        }
      }
      lastLogCountRendered = world._logsTotal;
    }

    if (renderStats) {
      void renderStats;
    }
    void MODE_CN;

    // 3D projected labels
    pool.forEach((d) => { d.style.display = 'none'; });
    if (cleanView) return;

    const w = window.innerWidth, h = window.innerHeight;
    const leftSafe = document.body.classList.contains('panel-open') || w > 900 ? Math.min(310, w * 0.26) : 4;
    const candidates = [];
    const pushCand = (x, y, z, html, cls, priority, hpFrac) => {
      tmpV.set(x, y, z).project(camera);
      if (tmpV.z < -1 || tmpV.z > 1) return;
      const sx = (tmpV.x * 0.5 + 0.5) * w;
      const sy = (-tmpV.y * 0.5 + 0.5) * h;
      if (sx < leftSafe || sx > w - 10 || sy < 62 || sy > h - 20) return;
      const dist = camera.position.distanceTo(tmpV.set(x, y, z));
      candidates.push({ sx, sy, html, cls, priority, dist, hpFrac });
    };

    for (const c of world.carriers) {
      pushCand(c.x, c.heave + 64, c.z, `CV-${c.hullNumber} ${c.name}`, 'cv', 5, null);
    }
    if (showHp || cameraMode === 'tank') {
      for (const t of world.tanks) {
        if (!t.alive) continue;
        const isSel = selectedTankIds.includes(t.id) || t.id === world.playerTankId;
        const isHov = hoveredUnit && hoveredUnit.kind === 'tank' && hoveredUnit.id === t.id;
        const dist = Math.hypot(t.x - camera.position.x, t.z - camera.position.z);
        if (!isSel && !isHov && dist > 1650) continue;
        const hpBar = `<span class="mini-hp"><i style="width:${Math.max(0, (t.hp / t.maxHp) * 100)}%"></i></span>`;
        pushCand(t.x, t.y + 4.6, t.z, `${t.code}${hpBar}`, t.team === 'blue' ? 'blue' : 'red', isSel || isHov ? 10 : 2, t.hp / t.maxHp);
      }
    }
    // Airborne jets get team-colored tags so AA engagements clearly show friendly vs hostile planes
    if (cameraMode !== 'jet') {
      for (const j of world.jets) {
        const jt = j.team || 'blue';
        const flyingState = j.state === 'strike' || j.state === 'egress' || j.state === 'loiter' || j.state === 'player' || j.state === 'return' || j.state === 'raidIngress' || j.state === 'raidEgress';
        if (!flyingState || j.y < 16) continue;
        const dist = Math.hypot(j.x - camera.position.x, j.y - camera.position.y, j.z - camera.position.z);
        if (dist > 3200) continue;
        const hpBar = j.hp < 99 ? `<span class="mini-hp"><i style="width:${Math.max(0, j.hp)}%"></i></span>` : '';
        const text = jt === 'red' ? `敌机 ${j.code}${hpBar}` : `✈ ${j.code}${hpBar}`;
        pushCand(j.x, j.y + 11, j.z, text, jt === 'red' ? 'red' : 'jet', jt === 'red' ? 11 : (j.hp < 100 ? 12 : 8), null);
      }
    }
    for (const s of world.structures) {
      if (!s.alive || s.kind !== 'aa') continue;
      const dist = Math.hypot(s.x - camera.position.x, s.z - camera.position.z);
      if (dist < 2800) pushCand(s.x, s.y + s.h + 10, s.z, s.team === 'blue' ? '蓝军防空' : '敌方防空', s.team === 'blue' ? 'jet' : 'sam', s.team === 'blue' ? 4 : 3, null);
    }

    candidates.sort((a, b) => (b.priority - a.priority) || (a.dist - b.dist));
    const placed = [];
    let used = 0;
    for (const c of candidates) {
      if (used >= pool.length) break;
      const bw = c.cls === 'cv' ? 96 : c.cls === 'jet' ? 58 : 44, bh = 22;
      const overlaps = placed.some((p) => Math.abs(p.x - c.sx) < (p.w + bw) * 0.5 - 4 && Math.abs(p.y - c.sy) < (p.h + bh) * 0.5 - 2);
      if (overlaps) continue;
      placed.push({ x: c.sx, y: c.sy, w: bw, h: bh });
      const el = pool[used++];
      el.className = `unit-label ${c.cls}`;
      el.style.display = 'block';
      el.style.transform = `translate(${Math.round(c.sx)}px, ${Math.round(c.sy)}px) translate(-50%, -100%)`;
      if (el._lastHtml !== c.html) {
        el.innerHTML = c.html;
        el._lastHtml = c.html;
      }
    }
  }

  return { showToast, appendLog, clearLog, updateUI };
}
