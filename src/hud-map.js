import { terrainHeight, slopeAt, coastLineX } from './terrain-math.js';

export const MAP_BOUNDS = { minX: -1080, maxX: 2320, minZ: -1380, maxZ: 1660 };

export function createMinimapController(canvas, handlers = {}) {
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const B = MAP_BOUNDS;

  const toMap = (x, z) => ({
    px: ((x - B.minX) / (B.maxX - B.minX)) * W,
    py: ((z - B.minZ) / (B.maxZ - B.minZ)) * H
  });
  const fromMap = (px, py) => ({
    x: B.minX + (px / W) * (B.maxX - B.minX),
    z: B.minZ + (py / H) * (B.maxZ - B.minZ)
  });

  // Pre-render shaded relief terrain + bathymetry once
  const bg = document.createElement('canvas');
  bg.width = W; bg.height = H;
  const bctx = bg.getContext('2d');
  const img = bctx.createImageData(W, H);
  const d = img.data;
  const step = 2;
  for (let py = 0; py < H; py += step) {
    for (let px = 0; px < W; px += step) {
      const x = B.minX + (px / W) * (B.maxX - B.minX);
      const z = B.minZ + (py / H) * (B.maxZ - B.minZ);
      const h = terrainHeight(x, z);
      const hx = terrainHeight(x + 12, z), hz = terrainHeight(x, z + 12);
      let r, g, b;
      if (h < 0) {
        const t = Math.min(1, -h / 16);
        r = 30 + (1 - t) * 44; g = 86 + (1 - t) * 50; b = 122 + (1 - t) * 34;
      } else {
        const shade = Math.max(0.45, Math.min(1.35, 0.92 + (h - hx) * 0.05 + (h - hz) * 0.05));
        if (h < 2.6) { r = 172; g = 158; b = 108; }
        else if (slopeAt(x, z) > 0.5 || h > 45) { r = 104; g = 104; b = 100; }
        else { r = 56 + h * 0.7; g = 92 + h * 0.5; b = 48 + h * 0.4; }
        r *= shade; g *= shade; b *= shade;
      }
      for (let dy = 0; dy < step && py + dy < H; dy++) {
        for (let dx = 0; dx < step && px + dx < W; dx++) {
          const i = ((py + dy) * W + (px + dx)) * 4;
          d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
        }
      }
    }
  }
  bctx.putImageData(img, 0, 0);

  // Draw coastline crisp line on static bg
  bctx.strokeStyle = 'rgba(240,232,180,0.85)';
  bctx.lineWidth = 1.3;
  bctx.beginPath();
  for (let z = B.minZ; z <= B.maxZ; z += 10) {
    const { px, py } = toMap(coastLineX(z), z);
    if (z === B.minZ) bctx.moveTo(px, py); else bctx.lineTo(px, py);
  }
  bctx.stroke();

  // Compass label on bg
  bctx.fillStyle = 'rgba(255,255,255,0.85)';
  bctx.font = 'bold 11px system-ui, sans-serif';
  bctx.fillText('N ↑', W - 24, 14);

  let redrawTimer = 0;

  function draw(world, camera, controlsTarget, selectedTankIds, playerTankId, selectedEnemyKey) {
    redrawTimer -= 1;
    ctx.drawImage(bg, 0, 0);

    // Red SAM engagement range rings (dashed)
    ctx.save();
    ctx.strokeStyle = 'rgba(255,72,60,0.32)';
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1;
    const samPxRadius = (1150 / (B.maxX - B.minX)) * W;
    for (const s of world.structures) {
      if (!s.alive || s.kind !== 'aa') continue;
      const { px, py } = toMap(s.x, s.z);
      ctx.beginPath();
      ctx.arc(px, py, samPxRadius, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Structures squares
    for (const s of world.structures) {
      const { px, py } = toMap(s.x, s.z);
      const sz = s.kind === 'hq' ? 5 : s.kind === 'aa' ? 4.5 : 3.5;
      ctx.fillStyle = s.alive ? (s.team === 'blue' ? '#4db8ff' : (s.kind === 'aa' ? '#ff6a3d' : '#ff3d3d')) : 'rgba(40,36,34,0.85)';
      ctx.fillRect(px - sz * 0.5, py - sz * 0.5, sz, sz);
      if (!s.alive) {
        ctx.strokeStyle = 'rgba(255,150,120,0.7)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(px - 3, py - 3); ctx.lineTo(px + 3, py + 3);
        ctx.moveTo(px + 3, py - 3); ctx.lineTo(px - 3, py + 3);
        ctx.stroke();
      }
    }

    // Selected unit set
    const selSet = new Set(selectedTankIds || []);

    // Tanks
    for (const t of world.tanks) {
      if (!t.alive) continue;
      const { px, py } = toMap(t.x, t.z);
      ctx.fillStyle = t.team === 'blue' ? '#39b9ff' : '#ff4b3e';
      ctx.beginPath();
      ctx.arc(px, py, t.id === playerTankId ? 3.6 : 2.5, 0, Math.PI * 2);
      ctx.fill();
      if (selSet.has(t.id) || t.id === playerTankId) {
        ctx.strokeStyle = '#b8f3ff';
        ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.arc(px, py, 5.2, 0, Math.PI * 2); ctx.stroke();
      }
    }

    // Selected enemy ring
    if (selectedEnemyKey) {
      const info = world.getTargetInfo(selectedEnemyKey);
      if (info && info.alive) {
        const { px, py } = toMap(info.x, info.z);
        ctx.strokeStyle = '#ffcf54';
        ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(px, py, 6, 0, Math.PI * 2); ctx.stroke();
      }
    }

    // Carriers as oriented hull silhouettes
    for (const c of world.carriers) {
      const { px, py } = toMap(c.x, c.z);
      // Ship local +Z forward maps to world (sin h, cos h): on map px ∝ x, py ∝ z
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(Math.sin(c.heading), Math.cos(c.heading)) * -1 + Math.PI);
      // Simpler: canvas rotate expects angle from +X axis: world direction (sin h, cos h) in map coords is (sin h, cos h), angle = atan2(cos h, sin h)
      ctx.restore();
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(Math.cos(c.heading), Math.sin(c.heading)));
      ctx.fillStyle = '#d8eefc';
      ctx.strokeStyle = '#2b6d9c';
      ctx.lineWidth = 1;
      const lenPx = (332 / (B.maxX - B.minX)) * W * 1.55; // slightly exaggerated for readability
      const widPx = (74 / (B.maxZ - B.minZ)) * H * 1.8;
      ctx.beginPath();
      ctx.moveTo(lenPx * 0.5, 0);
      ctx.lineTo(lenPx * 0.34, -widPx * 0.5);
      ctx.lineTo(-lenPx * 0.5, -widPx * 0.5);
      ctx.lineTo(-lenPx * 0.5, widPx * 0.5);
      ctx.lineTo(lenPx * 0.34, widPx * 0.5);
      ctx.closePath();
      ctx.fill(); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = '#eaf7ff';
      ctx.font = 'bold 8px system-ui, sans-serif';
      ctx.fillText(c.hullNumber, px - 5, py - 6);
    }

    // Active jets as cyan triangles
    for (const j of world.jets) {
      const { px, py } = toMap(j.x, j.z);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(Math.atan2(Math.cos(j.heading), Math.sin(j.heading)));
      ctx.fillStyle = (j.team === 'red') ? '#ff4b3e' : (j.id === world.playerJetId ? '#ffe14d' : '#6bf2ff');
      ctx.beginPath();
      ctx.moveTo(4.5, 0); ctx.lineTo(-3.5, -3); ctx.lineTo(-2, 0); ctx.lineTo(-3.5, 3);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Viewport focus crosshair box
    const focus = controlsTarget || { x: camera.position.x, z: camera.position.z };
    const { px: vx, py: vy } = toMap(focus.x, focus.z);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(vx - 7, vy - 5, 14, 10);

    // Legend strip
    ctx.fillStyle = 'rgba(8,14,22,0.72)';
    ctx.fillRect(4, H - 17, 164, 15);
    ctx.fillStyle = '#8fd4ff'; ctx.font = '9px system-ui, sans-serif';
    ctx.fillText('● 蓝坦克  ● 红坦克  ▬ 航母', 8, H - 6);
    void redrawTimer;
  }

  const handlePointer = (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const py = ((e.clientY - rect.top) / rect.height) * H;
    const { x, z } = fromMap(px, py);
    if (handlers.onPick) handlers.onPick({ x, z, button: e.button, altKey: e.altKey, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey });
  };

  canvas.addEventListener('pointerdown', handlePointer);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  return { draw, toMap, fromMap };
}
