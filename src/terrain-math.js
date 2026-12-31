// Unified land/sea floor height function shared by land mesh, tanks, bases and Gerstner water depth/surf (pure math + GLSL mirror)

export const OFFSHORE_ISLE = { x: 1950, z: 260, rScale: 110, amp: 38 };

function smooth01(t) {
  const u = Math.max(0, Math.min(1, t));
  return u * u * (3 - 2 * u);
}

export function coastLineX(z) {
  return -160 + 170 * Math.sin(0.0021 * z + 0.4) + 95 * Math.sin(0.0049 * z - 1.1) + 60 * Math.cos(0.0013 * z + 2.0);
}

// Three staging plateaus: blue base, red base, contested central valley
export const PLATEAUS = [
  { x: -430, z: 280, r0: 150, r1: 265, h: 8.5, name: '蓝军滨海基地' },
  { x: -410, z: -360, r0: 150, r1: 265, h: 10.5, name: '红军装甲集结区' },
  { x: -355, z: -25, r0: 115, r1: 220, h: 7.5, name: '中部争夺平原' }
];

export function terrainHeight(x, z) {
  const cx = coastLineX(z);
  const d = cx - x; // >0 inland (west), <0 sea (east)
  let h;
  if (d < 0) {
    const t = smooth01(-d / 95);
    h = -16 * t;
  } else {
    const t = smooth01(d / 65);
    h = 4.5 * t;
  }

  // Rolling inland hills ramping up away from beach
  const kIn = smooth01((d - 25) / 160);
  if (kIn > 0) {
    const hills =
      7.5 * Math.sin(x * 0.0065 + 0.7) * Math.cos(z * 0.0058 - 0.3) +
      5.2 * Math.sin(x * 0.0125 - z * 0.0095 + 1.4) +
      3.6 * Math.cos(x * 0.024 + z * 0.019);
    h += kIn * (6.5 + hills);
    // Far west mountain ridge backdrop
    const mx = (x + 980) / 230;
    const mt = Math.exp(-mx * mx);
    h += kIn * mt * (72 + 20 * Math.sin(z * 0.0048));
  }

  // Staging plateaus (smooth blend)
  for (const p of PLATEAUS) {
    const dx = x - p.x, dz = z - p.z;
    const r = Math.hypot(dx, dz);
    if (r < p.r1) {
      const w = 1 - smooth01((r - p.r0) / (p.r1 - p.r0));
      h = h + (p.h - h) * w;
    }
  }

  // Offshore island Gaussian bump
  const dxI = x - OFFSHORE_ISLE.x, dzI = z - OFFSHORE_ISLE.z;
  const rI = Math.hypot(dxI, dzI);
  if (rI < OFFSHORE_ISLE.rScale * 4.5) {
    const u = rI / OFFSHORE_ISLE.rScale;
    const ang = Math.atan2(dzI, dxI);
    const coastMod = 1 + 0.12 * Math.sin(3 * ang + 0.4) + 0.07 * Math.cos(5 * ang);
    const uu = u / coastMod;
    h += OFFSHORE_ISLE.amp * Math.exp(-uu * uu);
  }
  return h;
}

export function terrainHeightGLSL() {
  return `
float coastLineX(float z) {
  return -160.0 + 170.0 * sin(0.0021 * z + 0.4) + 95.0 * sin(0.0049 * z - 1.1) + 60.0 * cos(0.0013 * z + 2.0);
}
float sm01(float t) { float u = clamp(t, 0.0, 1.0); return u * u * (3.0 - 2.0 * u); }
float terrainHeight(vec2 p) {
  float x = p.x, z = p.y;
  float cx = coastLineX(z);
  float d = cx - x;
  float h;
  if (d < 0.0) { h = -16.0 * sm01(-d / 95.0); }
  else { h = 4.5 * sm01(d / 65.0); }
  float kIn = sm01((d - 25.0) / 160.0);
  float hills = 7.5 * sin(x * 0.0065 + 0.7) * cos(z * 0.0058 - 0.3) + 5.2 * sin(x * 0.0125 - z * 0.0095 + 1.4) + 3.6 * cos(x * 0.024 + z * 0.019);
  h += kIn * (6.5 + hills);
  float mx = (x + 980.0) / 230.0;
  float mt = exp(-mx * mx);
  h += kIn * mt * (72.0 + 20.0 * sin(z * 0.0048));
  ${PLATEAUS.map((pl) => `{ float r = length(p - vec2(${pl.x.toFixed(1)}, ${pl.z.toFixed(1)})); if (r < ${pl.r1.toFixed(1)}) { float w = 1.0 - sm01((r - ${pl.r0.toFixed(1)}) / ${(pl.r1 - pl.r0).toFixed(1)}); h = h + (${pl.h.toFixed(2)} - h) * w; } }`).join('\n  ')}
  vec2 di = p - vec2(${OFFSHORE_ISLE.x.toFixed(1)}, ${OFFSHORE_ISLE.z.toFixed(1)});
  float rI = length(di);
  if (rI < ${(OFFSHORE_ISLE.rScale * 4.5).toFixed(1)}) {
    float ang = atan(di.y, di.x);
    float cm = 1.0 + 0.12 * sin(3.0 * ang + 0.4) + 0.07 * cos(5.0 * ang);
    float uu = (rI / ${OFFSHORE_ISLE.rScale.toFixed(1)}) / cm;
    h += ${OFFSHORE_ISLE.amp.toFixed(1)} * exp(-uu * uu);
  }
  return h;
}
float islandHeight(vec2 p) { return terrainHeight(p); }
`;
}

export function terrainNormal(x, z, eps = 1.5) {
  const hl = terrainHeight(x - eps, z), hr = terrainHeight(x + eps, z);
  const hd = terrainHeight(x, z - eps), hu = terrainHeight(x, z + eps);
  // Surface y = h(x,z): normal = normalize(-dh/dx, 1, -dh/dz)
  const nx = (hl - hr) / (2 * eps), ny = 1, nz = (hd - hu) / (2 * eps);
  const l = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / l, y: ny / l, z: nz / l };
}

export function slopeAt(x, z, eps = 2.0) {
  const n = terrainNormal(x, z, eps);
  return Math.acos(Math.min(1, Math.max(-1, n.y)));
}

export function isNavigableWater(x, z) {
  return terrainHeight(x, z) < -5.5;
}

export function isTankLand(x, z) {
  return terrainHeight(x, z) > 1.4 && slopeAt(x, z) < 0.42;
}
