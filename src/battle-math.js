import { terrainHeight } from './terrain-math.js';

export const DEG = Math.PI / 180;
export const GRAVITY = 9.81;

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function wrapAngle(a) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

// Ship/aircraft local (+X port, +Y up, +Z forward) to world using Euler 'YXZ' (-pitch, heading, roll)
export function shipLocalToWorld(c, lx, ly, lz) {
  const r = c.roll || 0, p = c.pitch || 0, h = c.heading || 0;
  const cr = Math.cos(r), sr = Math.sin(r);
  const cp = Math.cos(p), sp = Math.sin(p);
  const ch = Math.cos(h), sh = Math.sin(h);
  const x1 = lx * cr - ly * sr;
  const y1 = lx * sr + ly * cr;
  const z1 = lz;
  const x2 = x1;
  const y2 = y1 * cp + z1 * sp;
  const z2 = -y1 * sp + z1 * cp;
  return {
    x: (c.x || 0) + x2 * ch + z2 * sh,
    y: (c.heave || 0) + y2,
    z: (c.z || 0) - x2 * sh + z2 * ch
  };
}

export function worldToShipLocal(c, wx, wy, wz) {
  const r = c.roll || 0, p = c.pitch || 0, h = c.heading || 0;
  const ch = Math.cos(h), sh = Math.sin(h);
  const dx = wx - (c.x || 0), dy = wy - (c.heave || 0), dz = wz - (c.z || 0);
  // Inverse Ry(h): Rx, Ry(-h) on (dx, dy, dz)
  const x2 = dx * ch - dz * sh;
  const y2 = dy;
  const z2 = dx * sh + dz * ch;
  // Inverse Rx(-p): rotate by +p: y3 = y2*cp - z2*sp? Verify forward was y2 = y1*cp + z1*sp, z2 = -y1*sp + z1*cp
  // Forward matrix [[cp, sp],[-sp, cp]] on (y1,z1): its inverse is [[cp,-sp],[sp,cp]] on (y2,z2)
  const cp = Math.cos(p), sp = Math.sin(p);
  const y1 = y2 * cp - z2 * sp;
  const z1 = y2 * sp + z2 * cp;
  // Inverse Rz(r): forward x1 = lx*cr - ly*sr, y1 = lx*sr + ly*cr -> inverse [[cr, sr],[-sr, cr]]
  const cr = Math.cos(r), sr = Math.sin(r);
  const lx = x2 * cr + y1 * sr;
  const ly = -x2 * sr + y1 * cr;
  return { x: lx, y: ly, z: z1 };
}

export function rotateLocalXZ(lx, lz, heading) {
  const ch = Math.cos(heading), sh = Math.sin(heading);
  return { x: lx * ch + lz * sh, z: -lx * sh + lz * ch };
}

export function headingFromTo(x0, z0, x1, z1) {
  return Math.atan2(x1 - x0, z1 - z0);
}

// Closed-form LOW-ARC ballistic launch velocity of exact speed v0 hitting (tx,ty,tz) from (mx,my,mz)
// Velocity is always constructed as v0 * unit(direction), with elevation clamped to [minElevRad, maxElevRad]
export function solveBallisticVelocity(mx, my, mz, tx, ty, tz, v0, gravity = GRAVITY, maxElevRad = Math.PI / 2 - 0.02, minElevRad = -Math.PI / 2 + 0.05) {
  const dx = tx - mx, dy = ty - my, dz = tz - mz;
  const dist = Math.hypot(dx, dz);
  let theta;
  if (dist < 0.5) {
    theta = clamp(Math.atan2(dy, Math.max(1, dist)), -0.2, 0.35);
  } else {
    const v2 = v0 * v0;
    const disc = v2 * v2 - gravity * (gravity * dist * dist + 2 * dy * v2);
    if (disc >= 0) {
      theta = Math.atan((v2 - Math.sqrt(disc)) / (gravity * dist)); // low direct-fire root, never high mortar arc
    } else {
      theta = Math.atan2(dy, dist) + 0.05; // out of range at flat elevation: direct line-of-sight slight lift
    }
  }
  theta = clamp(theta, minElevRad, maxElevRad);
  const invD = dist > 1e-4 ? 1 / dist : 0;
  const dirX = dx * invD, dirZ = dz * invD || (dist <= 1e-4 ? 1 : 0);
  const cp = Math.cos(theta), sp = Math.sin(theta);
  const vx = dirX * cp * v0, vy = sp * v0, vz = dirZ * cp * v0;
  const hSpeed = Math.hypot(vx, vz);
  return { vx, vy, vz, tof: dist / Math.max(1e-3, hSpeed), elevRad: theta };
}

export const LANDING = {
  angleDeg: 9,
  ox: -1.0,
  oz: -110.0,
  sStart: -53,
  sEnd: 103,
  sTd: -22,
  wireS: [-40, -28, -16, -4]
};

export const CATAPULTS = [
  { x0: -13, z0: 80, dx: 0, dz: 1, stroke: 78 },
  { x0: 4.5, z0: 80, dx: 0, dz: 1, stroke: 78 }
];

export const DECK_Y = 19.6;
export const WHEEL_CLEARANCE = 2.2;
export const TAN_GS = Math.tan(3.5 * DEG);

export function landingLocalXZ(s, e = 0) {
  const a = LANDING.angleDeg * DEG;
  const sa = Math.sin(a), ca = Math.cos(a);
  return {
    x: LANDING.ox + sa * s + ca * e,
    z: LANDING.oz + ca * s - sa * e
  };
}

export function landingProjectLocal(lx, lz) {
  const a = LANDING.angleDeg * DEG;
  const sa = Math.sin(a), ca = Math.cos(a);
  const dx = lx - LANDING.ox, dz = lz - LANDING.oz;
  return {
    s: dx * sa + dz * ca,
    e: dx * ca - dz * sa
  };
}

export function findNavigablePoint(wx, wz, isNavigable, minDepthFn, maxR = 1600) {
  if (isNavigable(wx, wz)) return { x: wx, z: wz, corrected: false };
  for (let r = 30; r <= maxR; r += 30) {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 18) {
      const nx = wx + Math.cos(a) * r, nz = wz + Math.sin(a) * r;
      if (isNavigable(nx, nz) && (!minDepthFn || minDepthFn(nx, nz))) {
        return { x: nx, z: nz, corrected: true };
      }
    }
  }
  return { x: wx, z: wz, corrected: false };
}

export function groundClearanceAt(x, y, z, waterY = 0) {
  return y - Math.max(terrainHeight(x, z), waterY);
}
