import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  applyCreasedNormals,
  loftRings,
  chamferBox,
  extrudeProfileZY,
  mergeColored,
  mergeStaticDirectMeshes,
  orientPlaneOutward
} from './geometry-utils.js';

// Local frame: +Z nose/forward, -Z tail/aft, +Y up, +X port(left), -X starboard(right).
const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const MAX_FOLD = 1.80;

const COL = {
  top: 0x9aa6b2,
  side: 0x8e9aa7,
  belly: 0xa9b3be,
  radome: 0x5f6b78,
  darkTrim: 0x6f7b88,
  panelLine: 0x747f8c,
  tire: 0x1d2024,
  hub: 0xd5dce4,
  strutWhite: 0xe6ecf2,
  steel: 0x9aa5b1,
  darkSteel: 0x3c434c,
  chrome: 0xeef3f8,
  bayDark: 0x1a1f26,
  ductDark: 0x14181d,
  nozA: 0x6b6258,
  nozB: 0x524b44,
  nozIn: 0x16181c,
  missBody: 0xdde3ea,
  missGrey: 0xc7cfd9,
  missSeeker: 0x46525f,
  yellow: 0xefc332,
  starBandBlue: 0x2d527a,
  red: 0xff2020,
  green: 0x20ff40,
  white: 0xffffff
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, Number.isFinite(v) ? v : 0));
}

// Fresh geometry factories (never reuse instances passed to merge functions).
function box(w, h, d) { return new THREE.BoxGeometry(w, h, d); }
function cyl(rt, rb, h, seg = 16, open = false) { return new THREE.CylinderGeometry(rt, rb, h, seg, 1, open); }
function sph(r, ws = 16, hs = 12) { return new THREE.SphereGeometry(r, ws, hs); }
function v3(x = 0, y = 0, z = 0) { return new THREE.Vector3(x, y, z); }

function makeMatrix(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ')),
    new THREE.Vector3(sx, sy, sz)
  );
}

function normalizePartGeo(p) {
  const src = p.geo;
  const g = src.index ? src.toNonIndexed() : src;
  if (!g.attributes.normal) g.computeVertexNormals();
  const count = g.attributes.position.count;
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(g.attributes.position.array.slice(0, count * 3), 3));
  out.setAttribute('normal', new THREE.BufferAttribute(g.attributes.normal.array.slice(0, count * 3), 3));
  const uv = new Float32Array(count * 2);
  if (g.attributes.uv) uv.set(g.attributes.uv.array.subarray(0, count * 2));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const cols = new Float32Array(count * 3);
  if (p.color !== undefined && p.color !== null) {
    const c = new THREE.Color(p.color);
    for (let i = 0; i < count; i++) {
      cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b;
    }
  } else if (g.attributes.color) {
    const ca = g.attributes.color;
    for (let i = 0; i < count; i++) {
      cols[i * 3] = ca.getX(i); cols[i * 3 + 1] = ca.getY(i); cols[i * 3 + 2] = ca.getZ(i);
    }
  } else {
    cols.fill(1);
  }
  out.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  if (g !== src) g.dispose();
  return out;
}

// Like mergeColored, but color == null preserves existing per-vertex colors.
function mergeColoredKeep(parts) {
  const geos = parts.map((p) => {
    const geo = normalizePartGeo(p);
    const hasT = p.x || p.y || p.z || p.rx || p.ry || p.rz ||
      (p.sx !== undefined && p.sx !== 1) || (p.sy !== undefined && p.sy !== 1) || (p.sz !== undefined && p.sz !== 1);
    if (hasT) {
      geo.applyMatrix4(makeMatrix(
        p.x || 0, p.y || 0, p.z || 0, p.rx || 0, p.ry || 0, p.rz || 0,
        p.sx === undefined ? 1 : p.sx, p.sy === undefined ? 1 : p.sy, p.sz === undefined ? 1 : p.sz
      ));
    }
    if (p.geo) p.geo.dispose();
    return geo;
  });
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

class PartCollector {
  constructor() { this.parts = []; }
  add(geo, color, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    this.parts.push({ geo, color, x, y, z, rx, ry, rz, sx, sy, sz });
    return this;
  }
  addRaw(geo, color = null) {
    this.parts.push({ geo, color });
    return this;
  }
  addCollector(other, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const outer = makeMatrix(x, y, z, rx, ry, rz);
    for (const p of other.parts) {
      const local = makeMatrix(p.x || 0, p.y || 0, p.z || 0, p.rx || 0, p.ry || 0, p.rz || 0,
        p.sx === undefined ? 1 : p.sx, p.sy === undefined ? 1 : p.sy, p.sz === undefined ? 1 : p.sz);
      p.geo.applyMatrix4(local);
      p.geo.applyMatrix4(outer);
      this.parts.push({ geo: p.geo, color: p.color });
    }
    other.parts = [];
    return this;
  }
  geo() {
    const hasKeep = this.parts.some((p) => p.color === null || p.color === undefined);
    const out = hasKeep ? mergeColoredKeep(this.parts) : mergeColored(this.parts);
    this.parts = [];
    ensureGoodNormals(out);
    return out;
  }
  mesh(material, castShadow = true, receiveShadow = true) {
    const m = new THREE.Mesh(this.geo(), material);
    m.castShadow = castShadow;
    m.receiveShadow = receiveShadow;
    return m;
  }
}

function ensureGoodNormals(geo) {
  const n = geo.attributes.normal;
  if (!n) return geo;
  for (let i = 0; i < n.count; i++) {
    const x = n.getX(i), y = n.getY(i), z = n.getZ(i);
    const l = Math.hypot(x, y, z);
    if (!Number.isFinite(l) || l < 0.5) n.setXYZ(i, 0, 1, 0);
    else if (Math.abs(l - 1) > 0.01) n.setXYZ(i, x / l, y / l, z / l);
  }
  n.needsUpdate = true;
  return geo;
}

// Robust closed-ring loft for arbitrary loft axes (convex cross-sections).
// Uses ring centroids for side walls and interior-shifted refs for caps.
function loftSafe(rings, creaseDeg = 38, opts = {}) {
  const capStart = opts.capStart !== false;
  const capEnd = opts.capEnd !== false;
  const flip = !!opts.flip;
  const m = rings[0].length;
  const nR = rings.length;
  const positions = [];
  const centers = rings.map((ring) => {
    const c = new THREE.Vector3();
    for (const p of ring) c.add(p);
    return c.multiplyScalar(1 / ring.length);
  });
  const axisVec = centers[nR - 1].clone().sub(centers[0]);
  const axisLen = axisVec.length();
  const axisDir = axisLen > 1e-6 ? axisVec.clone().divideScalar(axisLen) : new THREE.Vector3(0, 0, 1);
  const delta = Math.max(0.02, Math.min(2.0, axisLen * 0.3));

  const pushTri = (a, b, c, ref) => {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const tx = (a.x + b.x + c.x) / 3 - ref.x;
    const ty = (a.y + b.y + c.y) / 3 - ref.y;
    const tz = (a.z + b.z + c.z) / 3 - ref.z;
    const out = (nx * tx + ny * ty + nz * tz) >= 0;
    const keep = flip ? !out : out;
    if (keep) positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    else positions.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
  };

  const segRef = new THREE.Vector3();
  for (let r = 0; r < nR - 1; r++) {
    segRef.copy(centers[r]).add(centers[r + 1]).multiplyScalar(0.5);
    const r0 = rings[r], r1 = rings[r + 1];
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      pushTri(r0[i], r0[j], r1[j], segRef);
      pushTri(r0[i], r1[j], r1[i], segRef);
    }
  }
  if (capStart) {
    const ref = centers[0].clone().addScaledVector(axisDir, delta);
    const r0 = rings[0];
    for (let i = 1; i < m - 1; i++) pushTri(r0[0], r0[i], r0[i + 1], ref);
  }
  if (capEnd) {
    const ref = centers[nR - 1].clone().addScaledVector(axisDir, -delta);
    const rl = rings[nR - 1];
    for (let i = 1; i < m - 1; i++) pushTri(rl[0], rl[i], rl[i + 1], ref);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array((positions.length / 3) * 2), 2));
  applyCreasedNormals(g, (creaseDeg * Math.PI) / 180);
  return ensureGoodNormals(g);
}

// 24-point cross-section template with tunable chine sharpness (chineW: 0 ellipse, 1 diamond).
function makeTemplate(chineW = 0.55) {
  const qx = (u) => chineW * (1 - u) + (1 - chineW) * Math.cos(u * Math.PI * 0.5);
  const qy = (u) => chineW * u + (1 - chineW) * Math.sin(u * Math.PI * 0.5);
  const t = [];
  for (let i = 0; i <= 6; i++) { const u = i / 6; t.push([qx(u), qy(u)]); }
  for (let i = 7; i <= 12; i++) { const u = (12 - i) / 6; t.push([-qx(u), qy(u)]); }
  for (let i = 13; i <= 18; i++) { const u = (i - 12) / 6; t.push([-qx(u), -qy(u)]); }
  for (let i = 19; i <= 23; i++) { const u = (24 - i) / 6; t.push([qx(u), -qy(u)]); }
  return t;
}

function stationAt(stations, z) {
  let i = 0;
  for (; i < stations.length - 2; i++) {
    const za = stations[i].z, zb = stations[i + 1].z;
    if ((z <= za && z >= zb) || (z >= za && z <= zb)) break;
  }
  const a = stations[i], b = stations[i + 1];
  const dz = b.z - a.z;
  const t = Math.abs(dz) > 1e-8 ? clamp((z - a.z) / dz, 0, 1) : 0;
  const out = { z };
  for (const k of Object.keys(a)) {
    if (k === 'z') continue;
    out[k] = (a[k] !== undefined ? a[k] : 0) + ((b[k] !== undefined ? b[k] : 0) - (a[k] !== undefined ? a[k] : 0)) * t;
  }
  return out;
}

function fusePoint(stations, tmpl, z, theta) {
  const s = stationAt(stations, z);
  const n = tmpl.length;
  const f = ((((theta % TAU) + TAU) % TAU) / TAU) * n;
  const i0 = Math.floor(f) % n;
  const i1 = (i0 + 1) % n;
  const fr = f - Math.floor(f);
  const ux = tmpl[i0][0] + (tmpl[i1][0] - tmpl[i0][0]) * fr;
  const uy = tmpl[i0][1] + (tmpl[i1][1] - tmpl[i0][1]) * fr;
  const ry = uy >= 0 ? s.ryTop : s.ryBot;
  return new THREE.Vector3((s.cx || 0) + s.rx * ux, (s.cy || 0) + ry * uy, z);
}

function hullFrame(stations, tmpl, z, theta, offset = 0.03) {
  const zMin = Math.min(stations[0].z, stations[stations.length - 1].z) + 0.02;
  const zMax = Math.max(stations[0].z, stations[stations.length - 1].z) - 0.02;
  const zc = clamp(z, zMin, zMax);
  const p = fusePoint(stations, tmpl, zc, theta);
  const tTh = fusePoint(stations, tmpl, zc, theta + 0.012).sub(fusePoint(stations, tmpl, zc, theta - 0.012));
  const tZ = fusePoint(stations, tmpl, clamp(zc + 0.03, zMin, zMax), theta)
    .sub(fusePoint(stations, tmpl, clamp(zc - 0.03, zMin, zMax), theta));
  const n = new THREE.Vector3().crossVectors(tTh, tZ);
  if (n.lengthSq() < 1e-12) n.set(Math.cos(theta), Math.sin(theta), 0);
  if (n.x * Math.cos(theta) + n.y * Math.sin(theta) < 0) n.negate();
  n.normalize();
  return { pos: p.addScaledVector(n, offset), normal: n };
}

function gridPatchGeo(evalFn, hintFn, nu, nv, uvRect = [0, 0, 1, 1]) {
  const pos = [], uvs = [], idx = [];
  for (let j = 0; j <= nv; j++) {
    const t = j / nv;
    for (let i = 0; i <= nu; i++) {
      const s = i / nu;
      const p = evalFn(s, t);
      pos.push(p.x, p.y, p.z);
      uvs.push(uvRect[0] + (uvRect[2] - uvRect[0]) * s, uvRect[1] + (uvRect[3] - uvRect[1]) * t);
    }
  }
  const row = nu + 1;
  for (let j = 0; j < nv; j++) {
    for (let i = 0; i < nu; i++) {
      const a = j * row + i, b = a + 1, d = a + row, c = d + 1;
      idx.push(a, b, c, a, c, d);
    }
  }
  // Check winding of first quad against outward hint at patch center.
  const pA = new THREE.Vector3().fromArray(pos, 0);
  const pB = new THREE.Vector3().fromArray(pos, 3);
  const pD = new THREE.Vector3().fromArray(pos, row * 3);
  const fn = new THREE.Vector3().crossVectors(pB.clone().sub(pA), pD.clone().sub(pA));
  const hint = hintFn(0.5, 0.5);
  if (fn.dot(hint) < 0) {
    for (let k = 0; k < idx.length; k += 6) {
      const tmp1 = idx[k + 1], tmp2 = idx[k + 2];
      idx[k + 1] = idx[k + 5]; idx[k + 2] = idx[k + 4];
      idx[k + 4] = tmp2; idx[k + 5] = tmp1;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return ensureGoodNormals(g);
}

function hullPatchGeo(stations, tmpl, zA, zB, thA, thB, nu, nv, offset = 0.03, uvRect = [0, 0, 1, 1]) {
  return gridPatchGeo(
    (s, t) => hullFrame(stations, tmpl, zA + (zB - zA) * s, thA + (thB - thA) * t, offset).pos,
    (s, t) => hullFrame(stations, tmpl, zA + (zB - zA) * s, thA + (thB - thA) * t, 0).normal,
    nu, nv, uvRect
  );
}

// NACA 00xx symmetric thickness factor normalized to ~1 at max thickness (u=0.3).
function nacaFactor(u) {
  const uu = clamp(u, 0, 1);
  const v = 0.2969 * Math.sqrt(uu) - 0.126 * uu - 0.3516 * uu * uu +
    0.2843 * uu * uu * uu - 0.1036 * uu * uu * uu * uu;
  return v / 0.10007;
}

function airfoilHalf(u, halfT) { return nacaFactor(u) * halfT; }

function wingSample(stations, x) {
  let s0 = stations[0], s1 = stations[stations.length - 1];
  if (x <= s0.x) return { ...s0 };
  if (x >= s1.x) return { ...s1 };
  for (let i = 0; i < stations.length - 1; i++) {
    if (x >= stations[i].x && x <= stations[i + 1].x) {
      s0 = stations[i]; s1 = stations[i + 1]; break;
    }
  }
  const t = s1.x !== s0.x ? (x - s0.x) / (s1.x - s0.x) : 0;
  return {
    x,
    y: s0.y + (s1.y - s0.y) * t,
    leZ: s0.leZ + (s1.leZ - s0.leZ) * t,
    chord: s0.chord + (s1.chord - s0.chord) * t,
    halfT: s0.halfT + (s1.halfT - s0.halfT) * t,
    twist: (s0.twist || 0) + ((s1.twist || 0) - (s0.twist || 0)) * t
  };
}

function wingRing(st, m = 18) {
  const ring = [];
  const ct = Math.cos(st.twist || 0), stw = Math.sin(st.twist || 0);
  for (let k = 0; k < m; k++) {
    const th = (k / m) * TAU;
    const u = 0.5 * (1 - Math.cos(th));
    const side = Math.sin(th);
    const dz = -u * st.chord;
    const dy = side * airfoilHalf(u, st.halfT);
    ring.push(new THREE.Vector3(st.x, st.y + dz * stw + dy * ct, st.leZ + dz * ct - dy * stw));
  }
  return ring;
}

function wingLoft(stations, m = 18, creaseDeg = 24) {
  return loftSafe(stations.map((s) => wingRing(s, m)), creaseDeg);
}

function wingTopY(stations, x, z) {
  const s = wingSample(stations, x);
  const u = clamp((s.leZ - z) / s.chord, 0, 1);
  const dz = -u * s.chord, dy = airfoilHalf(u, s.halfT);
  const tw = s.twist || 0;
  return s.y + dz * Math.sin(tw) + dy * Math.cos(tw);
}

function strutGeo(a, b, rTop, rBot, seg = 12) {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = Math.max(1e-4, dir.length());
  const g = cyl(rTop, rBot, len, seg);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  g.applyQuaternion(q);
  g.translate((a.x + b.x) * 0.5, (a.y + b.y) * 0.5, (a.z + b.z) * 0.5);
  return g;
}

function boxBetweenZ(p0, p1, w, h, upHint) {
  const zAxis = new THREE.Vector3().subVectors(p1, p0);
  const len = Math.max(1e-4, zAxis.length());
  zAxis.normalize();
  let xAxis = new THREE.Vector3().crossVectors(upHint, zAxis);
  if (xAxis.lengthSq() < 1e-6) xAxis = new THREE.Vector3().crossVectors(new THREE.Vector3(1, 0, 0), zAxis);
  xAxis.normalize();
  const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
  const m = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  m.setPosition((p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5, (p0.z + p1.z) * 0.5);
  const g = box(w, h, len);
  g.applyMatrix4(m);
  return g;
}

function addWheel(col, x, yAxle, z, R, width, tireColor = COL.tire, hubColor = COL.hub) {
  col.add(cyl(R, R, width, 24), tireColor, x, yAxle, z, 0, 0, Math.PI / 2);
  col.add(cyl(R * 0.58, R * 0.58, width + 0.014, 16), hubColor, x, yAxle, z, 0, 0, Math.PI / 2);
  col.add(cyl(R * 0.25, R * 0.25, width + 0.04, 12), COL.darkSteel, x, yAxle, z, 0, 0, Math.PI / 2);
}

// Missile along +Z, centered at (x, y, z). 4 forward + 4 rear fins, seeker & yellow band.
function addMissile(col, opts) {
  const {
    x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0,
    length = 3.1, radius = 0.105, bodyColor = COL.missBody,
    seekerColor = COL.missSeeker, bandColor = COL.yellow,
    finSpan = 0.27, noseLen = length * 0.22
  } = opts;
  const mc = new PartCollector();
  const z0 = -length * 0.5, z1 = length * 0.5;
  const zNose = z1 - noseLen;
  const bodyLen = zNose - z0;
  mc.add(cyl(radius, radius, bodyLen, 18), bodyColor, 0, 0, (z0 + zNose) * 0.5, Math.PI / 2, 0, 0);
  mc.add(cyl(0.012, radius, noseLen, 18), seekerColor, 0, 0, zNose + noseLen * 0.5, Math.PI / 2, 0, 0);
  mc.add(cyl(radius + 0.004, radius + 0.004, 0.11, 18), bandColor, 0, 0, zNose - 0.12, Math.PI / 2, 0, 0);
  mc.add(cyl(radius * 0.86, radius * 0.92, 0.08, 14), COL.darkSteel, 0, 0, z0 + 0.04, Math.PI / 2, 0, 0);
  // Tail nozzle inner dark disc
  mc.add(cyl(radius * 0.62, radius * 0.62, 0.02, 12), COL.nozIn, 0, 0, z0 - 0.002, Math.PI / 2, 0, 0);

  const addFinSet = (zCenter, spanOut, chordRoot, chordTip, sweep) => {
    const r0 = radius * 0.82;
    const prof = [
      [zCenter + chordRoot * 0.45, r0],
      [zCenter - chordRoot * 0.55, r0],
      [zCenter - chordRoot * 0.55 - sweep, spanOut],
      [zCenter + chordRoot * 0.45 - sweep, spanOut]
    ];
    void chordTip;
    for (let k = 0; k < 4; k++) {
      const fg = extrudeProfileZY(prof, 0.014, 0.002);
      fg.rotateZ((k * Math.PI) / 2);
      mc.addRaw(fg, bodyColor);
    }
  };
  addFinSet(zNose - length * 0.16, finSpan, 0.30, 0.2, 0.10);
  addFinSet(z0 + length * 0.13, finSpan * 1.12, 0.48, 0.3, 0.18);
  col.addCollector(mc, x, y, z, rx, ry, rz);
}

function drawStarPath(ctx, cx, cy, rOuter, rInner) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// Decal atlas (1024x1024 in browser, 1x1 DataTexture in Node).
// UV rects: code=[0,0.5,0.5,1], star=[0.5,0.5,1,1], flash=[0,0,0.5,0.5], rescue=[0.5,0,1,0.5]
const UV_CODE = [0.02, 0.52, 0.48, 0.98];
const UV_STAR = [0.52, 0.52, 0.98, 0.98];
const UV_FLASH = [0.03, 0.03, 0.47, 0.47];
const UV_RESCUE = [0.53, 0.03, 0.97, 0.47];

function createDecalAssets(code, accentHex = '#1f6fd0', bandHex = '#244a78') {
  let tex;
  if (typeof document === 'undefined') {
    tex = new THREE.DataTexture(new Uint8Array([200, 200, 204, 255]), 1, 1);
    tex.needsUpdate = true;
  } else {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 1024;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, 1024, 1024);
    const codeStr = String(code || '301');

    // Quadrant A (canvas x 0..512, y 0..512): large modex code
    ctx.save();
    ctx.translate(256, 256);
    ctx.font = `italic bold ${codeStr.length > 3 ? 150 : 205}px "Arial Black", Impact, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(228,234,240,0.88)';
    ctx.strokeText(codeStr, 0, 12);
    ctx.fillStyle = '#202b37';
    ctx.fillText(codeStr, 0, 12);
    ctx.restore();

    // Quadrant B: friendly blue naval star roundel on white disc
    ctx.save();
    ctx.beginPath(); ctx.arc(768, 256, 212, 0, Math.PI * 2); ctx.fillStyle = '#eef4fa'; ctx.fill();
    drawStarPath(ctx, 768, 256, 182, 182 * 0.382);
    ctx.fillStyle = '#1b6ed6';
    ctx.fill();
    ctx.lineJoin = 'round';
    ctx.lineWidth = 8;
    ctx.strokeStyle = '#e8f2fc';
    ctx.stroke();
    ctx.restore();

    // Quadrant C (canvas x 0..512, y 512..1024): squadron tail flash bands
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 512, 512, 512); ctx.clip();
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 556, 512, 110);
    ctx.fillStyle = '#f0cb46';
    ctx.fillRect(0, 666, 512, 24);
    ctx.fillStyle = bandHex;
    ctx.fillRect(0, 690, 512, 130);
    ctx.fillStyle = '#f0cb46';
    ctx.fillRect(0, 820, 512, 24);
    ctx.fillStyle = accentHex;
    ctx.fillRect(0, 844, 512, 96);
    ctx.restore();

    // Quadrant D (canvas x 512..1024, y 512..1024): rescue stencil + warning arrow
    ctx.save();
    ctx.fillStyle = accentHex;
    ctx.font = 'bold 78px "Arial", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('RESCUE', 768, 650);
    // Arrow pointing left (+nose direction chosen by placement)
    ctx.beginPath();
    ctx.moveTo(600, 770); ctx.lineTo(670, 716); ctx.lineTo(670, 752);
    ctx.lineTo(930, 752); ctx.lineTo(930, 788); ctx.lineTo(670, 788);
    ctx.lineTo(670, 824); ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(700, 930); ctx.lineTo(650, 856); ctx.lineTo(750, 856); ctx.closePath();
    ctx.fillStyle = '#e9b92c';
    ctx.fill();
    ctx.strokeStyle = '#2a2415'; ctx.lineWidth = 6; ctx.stroke();
    ctx.restore();

    tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
  }

  const material = new THREE.MeshStandardMaterial({
    map: tex,
    transparent: true,
    roughness: 0.6,
    metalness: 0.1,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    depthWrite: false
  });
  return { texture: tex, material };
}

function remapUV(geo, rect) {
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i), v = uv.getY(i);
    uv.setXY(i, rect[0] + (rect[2] - rect[0]) * u, rect[1] + (rect[3] - rect[1]) * v);
  }
  uv.needsUpdate = true;
  return geo;
}

function addFlatDecal(decalGroup, mat, w, h, rect, pos, normalHint = null, euler = null) {
  const geo = remapUV(new THREE.PlaneGeometry(w, h), rect);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  if (normalHint) {
    orientPlaneOutward(mesh, pos, normalHint);
  } else {
    mesh.position.copy(pos);
    if (euler) mesh.rotation.set(euler[0], euler[1], euler[2]);
  }
  decalGroup.add(mesh);
  return mesh;
}

function addHullDecal(decalGroup, mat, stations, tmpl, zA, zB, thA, thB, rect, offset = 0.042, nu = 6, nv = 5) {
  const geo = hullPatchGeo(stations, tmpl, zA, zB, thA, thB, nu, nv, offset, rect);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  decalGroup.add(mesh);
  return mesh;
}

function addWingDecal(decalGroup, mat, stationsX, x0, x1, z0, z1, rect, offset = 0.05, nu = 5, nv = 5) {
  const geo = gridPatchGeo(
    (s, t) => {
      const x = x0 + (x1 - x0) * s;
      const z = z0 + (z1 - z0) * t;
      return new THREE.Vector3(x, wingTopY(stationsX, x, z) + offset, z);
    },
    () => new THREE.Vector3(0, 1, 0),
    nu, nv, rect
  );
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  decalGroup.add(mesh);
  return mesh;
}

function buildLightsMesh(bulbs, mats) {
  const col = new PartCollector();
  for (const b of bulbs) {
    col.add(sph(b.r || 0.05, 12, 8), b.color, b.x, b.y, b.z);
    if (b.halo) col.add(box(b.r * 1.6, b.r * 1.6, b.r * 0.6), b.color, b.x, b.y, b.z - b.r * 0.8);
  }
  return col.mesh(mats.lightsMat, false, false);
}

function dummyGroup(parent) {
  const g = new THREE.Group();
  if (parent) parent.add(g);
  return g;
}

function buildHookAssembly(mats, { wheelBottomY, pivotY, pivotZ, tipZ, bodyColor = COL.side }) {
  const hook = new THREE.Group();
  hook.position.set(0, pivotY, pivotZ);

  const dyD = (wheelBottomY + 0.14) - pivotY;
  const dzD = tipZ - pivotZ;
  const R = Math.hypot(dyD, dzD);
  const alphaDown = Math.atan2(-dzD, -dyD);
  const dzS = -0.995 * R;
  const dyS = -Math.sqrt(Math.max(1e-6, R * R - dzS * dzS));
  const alphaStow = Math.atan2(-dzS, -dyS);

  const col = new PartCollector();
  col.add(box(0.24, 0.18, 0.30), COL.steel, 0, 0, 0);
  col.add(cyl(0.045, 0.045, 0.34, 12), COL.darkSteel, 0, 0, 0, 0, 0, Math.PI / 2);
  // Main shank along local -Y (tip reference exactly at (0, -R, 0))
  col.add(strutGeo(v3(0, -0.04, 0), v3(0, -(R - 0.14), 0), 0.042, 0.058, 10), COL.strutWhite);
  col.add(box(0.12, R * 0.56, 0.11), bodyColor, 0, -R * 0.32, 0);
  col.add(strutGeo(v3(0.09, -0.08, 0.02), v3(0.06, -R * 0.45, -0.02), 0.022, 0.028, 10), COL.steel);
  // Cross-bar (wire engagement bar) & claw horns near tip
  col.add(box(0.36, 0.06, 0.075), COL.steel, 0, -R + 0.12, 0);
  col.add(strutGeo(v3(-0.17, -R + 0.12, 0), v3(-0.05, -R + 0.035, 0.03), 0.026, 0.024, 8), COL.steel);
  col.add(strutGeo(v3(0.17, -R + 0.12, 0), v3(0.05, -R + 0.035, 0.03), 0.026, 0.024, 8), COL.steel);
  // Tip block bottom-back center is exactly (0, -R, 0) (corners at x=±0.06 -> <0.07m)
  col.add(box(0.12, 0.06, 0.10), COL.darkSteel, 0, -R + 0.03, 0.05);
  hook.add(col.mesh(mats.bodyMat));

  return { hook, alphaDown, alphaStow };
}

function buildMainGearLeg(col, { x, z, wheelBottomY, R, tireW, legTopY, sideSign }) {
  const yAxle = wheelBottomY + R;
  addWheel(col, x, yAxle, z, R, tireW);
  col.add(cyl(0.062, 0.062, tireW + 0.2, 12), COL.darkSteel, x, yAxle, z, 0, 0, Math.PI / 2);
  const h = Math.max(0.3, legTopY - yAxle);
  col.add(strutGeo(v3(x, yAxle + 0.04, z), v3(x, yAxle + h * 0.54, z), 0.048, 0.054, 12), COL.chrome);
  col.add(strutGeo(v3(x, yAxle + h * 0.44, z), v3(x, legTopY, z), 0.08, 0.094, 14), COL.strutWhite);
  // Scissor torque links
  const kx = x + sideSign * 0.05;
  col.add(strutGeo(v3(kx, yAxle + h * 0.52, z + 0.04), v3(kx, yAxle + h * 0.28, z + 0.14), 0.02, 0.02, 8), COL.darkSteel);
  col.add(strutGeo(v3(kx, yAxle + h * 0.28, z + 0.14), v3(kx, yAxle + 0.1, z + 0.04), 0.02, 0.02, 8), COL.darkSteel);
  // Diagonal drag brace & small strut door
  col.add(strutGeo(v3(x - sideSign * 0.24, legTopY - 0.02, z - 0.24), v3(x, yAxle + h * 0.42, z), 0.03, 0.034, 10), COL.steel);
  col.add(box(0.028, Math.min(0.55, h * 0.62), 0.36), COL.strutWhite, x + sideSign * 0.13, legTopY - Math.min(0.32, h * 0.34), z);
  col.add(box(0.18, 0.08, 0.22), COL.darkSteel, x, legTopY - 0.04, z);
}

function buildNoseGearAssembly(mats, opts) {
  const {
    wheelBottomY, noseGearZ, trunnionY, axleR = 0.29, halfTrack = 0.23, tireW = 0.16,
    bodyColor = COL.side, launchBar = true
  } = opts;
  const gearNose = new THREE.Group();
  gearNose.position.set(0, trunnionY, noseGearZ);

  const col = new PartCollector();
  const yAxleL = (wheelBottomY + axleR) - trunnionY;
  addWheel(col, halfTrack, yAxleL, 0, axleR, tireW);
  addWheel(col, -halfTrack, yAxleL, 0, axleR, tireW);
  col.add(box(halfTrack * 2 + 0.08, 0.085, 0.10), COL.darkSteel, 0, yAxleL, 0);
  col.add(strutGeo(v3(0, yAxleL + 0.02, 0), v3(0, yAxleL + 0.82, 0), 0.046, 0.05, 12), COL.chrome);
  col.add(strutGeo(v3(0, yAxleL + 0.66, 0), v3(0, -0.04, 0), 0.072, 0.082, 14), COL.strutWhite);
  // Torque links forward of strut
  col.add(strutGeo(v3(0, yAxleL + 0.68, 0.06), v3(0, yAxleL + 0.40, 0.16), 0.02, 0.02, 8), COL.darkSteel);
  col.add(strutGeo(v3(0, yAxleL + 0.40, 0.16), v3(0, yAxleL + 0.12, 0.06), 0.02, 0.02, 8), COL.darkSteel);
  // Drag brace & steering actuator
  col.add(strutGeo(v3(0, -0.14, -0.30), v3(0, yAxleL + 0.92, 0.02), 0.032, 0.038, 10), COL.steel);
  col.add(strutGeo(v3(-0.11, yAxleL + 1.08, 0.04), v3(-0.11, yAxleL + 0.58, 0.07), 0.028, 0.032, 10), COL.steel);
  // Nose gear door pair & taxi lamp housing
  col.add(box(0.024, 0.62, 0.30), COL.strutWhite, 0.13, yAxleL + 1.05, -0.02);
  col.add(box(0.024, 0.62, 0.30), COL.strutWhite, -0.13, yAxleL + 1.05, -0.02);
  col.add(box(0.11, 0.10, 0.08), COL.strutWhite, 0, yAxleL + 0.95, 0.11);

  if (launchBar) {
    const lb = new PartCollector();
    const p0 = v3(0, yAxleL + 0.62, 0.05);
    const p1 = v3(0, (wheelBottomY + 0.06) - trunnionY, 0.78);
    lb.add(boxBetweenZ(p0, p1, 0.055, 0.05, v3(1, 0, 0)), COL.strutWhite);
    lb.add(strutGeo(v3(0.05, p0.y, 0.04), v3(0.03, p1.y + 0.12, p1.z - 0.1), 0.018, 0.02, 8), COL.steel);
    lb.add(box(0.15, 0.035, 0.12), COL.darkSteel, 0, p1.y, 0.74);
    lb.add(box(0.12, 0.09, 0.10), COL.steel, 0, p0.y, 0.04);
    const lbGeo = mergeColoredKeep(lb.parts);
    lbGeo.computeBoundingBox();
    const bb = lbGeo.boundingBox;
    const targetMinY = (wheelBottomY + 0.03) - trunnionY;
    lbGeo.translate(0, targetMinY - bb.min.y, 0.80 - bb.max.z);
    col.addRaw(lbGeo, null);
  }

  gearNose.add(col.mesh(mats.bodyMat));
  return gearNose;
}

function paintVertices(geo, fn) {
  const pos = geo.attributes.position;
  const arr = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    c.set(fn(pos.getX(i), pos.getY(i), pos.getZ(i), i));
    arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

function mirrorStationsX(stations) {
  return stations.map((s) => ({ ...s, x: -s.x })).reverse();
}

function insertZStations(stations, extraZs) {
  const sorted = [...stations].sort((a, b) => b.z - a.z);
  const allZ = new Set(sorted.map((s) => s.z));
  for (const z of extraZs) if (!allZ.has(z)) allZ.add(z);
  const list = [...allZ].sort((a, b) => b - a);
  return list.map((z) => stationAt(sorted, z));
}

function addWingLine(col, stationsX, x0, x1, uChord, halfSpanZ, color, offset = 0.014, top = true) {
  const nu = 10;
  const evalFn = (s, t) => {
    const x = x0 + (x1 - x0) * s;
    const st = wingSample(stationsX, x);
    const u = clamp(uChord + (t - 0.5) * (halfSpanZ * 2 / st.chord), 0.02, 0.98);
    const z = st.leZ - u * st.chord;
    const ySurf = wingTopY(stationsX, x, z);
    const dy = (ySurf - st.y) * (top ? 1 : -1);
    void dy;
    return new THREE.Vector3(x, (top ? ySurf + offset : (2 * st.y - ySurf) - offset), z);
  };
  const geo = gridPatchGeo(evalFn, () => new THREE.Vector3(0, top ? 1 : -1, 0), nu, 1);
  col.addRaw(geo, color);
}

function addCanopyBow(col, z, rx, cy, ry, tubeR, color, th0 = -0.04 * Math.PI, th1 = 1.04 * Math.PI) {
  const steps = 22;
  let prev = null;
  for (let i = 0; i <= steps; i++) {
    const th = th0 + (th1 - th0) * (i / steps);
    const p = v3((rx + 0.012) * Math.cos(th), cy + (ry + 0.012) * Math.sin(th), z);
    if (prev) col.add(strutGeo(prev, p, tubeR, tubeR, 8), color);
    prev = p;
  }
}

function circleRingZ(cx, cy, z, r, m = 24) {
  const ring = [];
  for (let i = 0; i < m; i++) {
    const a = (i / m) * TAU;
    ring.push(v3(cx + r * Math.cos(a), cy + r * Math.sin(a), z));
  }
  return ring;
}

function makeFlameGeo(len, rBase, stops, stations = 20, m = 20, wobble = 0.08) {
  const rings = [];
  for (let i = 0; i <= stations; i++) {
    const t = i / stations;
    const z = 0.12 - t * (len + 0.12);
    const taper = Math.pow(1 - t, 0.78);
    const r = Math.max(0.022, rBase * taper * (1 + wobble * Math.sin(t * 26)));
    rings.push(circleRingZ(0, 0, z, r, m));
  }
  const geo = loftSafe(rings, 42);
  const cA = new THREE.Color(), cB = new THREE.Color();
  paintVertices(geo, (x, y, z) => {
    const t = clamp((0.12 - z) / (len + 0.12), 0, 1);
    let k = 0;
    while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const a = stops[k], b = stops[k + 1];
    const f = clamp((t - a[0]) / Math.max(1e-5, b[0] - a[0]), 0, 1);
    cA.set(a[1]); cB.set(b[1]);
    cA.lerp(cB, f);
    return cA;
  });
  return geo;
}

function buildFighter(mats, code) {
  const group = new THREE.Group();
  group.name = `fighter-${code}`;
  const parts = {};
  const body = new PartCollector();
  const wheelBottomY = -2.20;
  const tmpl = makeTemplate(0.50);

  // ---- 1. Chined smooth fuselage loft ----
  const FST_BASE = [
    { z: 9.10, cy: 0.10, rx: 0.035, ryTop: 0.035, ryBot: 0.035 },
    { z: 8.75, cy: 0.10, rx: 0.22, ryTop: 0.21, ryBot: 0.20 },
    { z: 8.15, cy: 0.09, rx: 0.45, ryTop: 0.43, ryBot: 0.39 },
    { z: 7.35, cy: 0.08, rx: 0.65, ryTop: 0.59, ryBot: 0.54 },
    { z: 6.55, cy: 0.06, rx: 0.80, ryTop: 0.70, ryBot: 0.63 },
    { z: 5.80, cy: 0.04, rx: 0.88, ryTop: 0.77, ryBot: 0.72 },
    { z: 4.80, cy: 0.02, rx: 0.88, ryTop: 0.81, ryBot: 0.82 },
    { z: 3.80, cy: 0.00, rx: 0.86, ryTop: 0.83, ryBot: 0.88 },
    { z: 2.80, cy: -0.02, rx: 0.76, ryTop: 0.84, ryBot: 0.92 },
    { z: 1.80, cy: -0.02, rx: 0.72, ryTop: 0.90, ryBot: 0.96 },
    { z: 1.25, cy: -0.02, rx: 0.78, ryTop: 0.94, ryBot: 0.98 },
    { z: 0.40, cy: -0.02, rx: 1.38, ryTop: 1.04, ryBot: 1.02 },
    { z: -0.80, cy: -0.02, rx: 1.98, ryTop: 1.12, ryBot: 1.00 },
    { z: -2.40, cy: -0.02, rx: 2.10, ryTop: 1.08, ryBot: 0.98 },
    { z: -4.40, cy: 0.00, rx: 1.98, ryTop: 1.00, ryBot: 0.90 },
    { z: -6.40, cy: 0.02, rx: 1.78, ryTop: 0.90, ryBot: 0.78 },
    { z: -7.50, cy: 0.02, rx: 1.66, ryTop: 0.83, ryBot: 0.72 },
    { z: -7.76, cy: 0.00, rx: 1.60, ryTop: 0.80, ryBot: 0.68 }
  ];
  const FST = insertZStations(FST_BASE, [6.50, 6.44, -7.52, -7.58]);
  const fuseGeo = loftSafe(FST.map((s) => {
    const ring = [];
    for (let i = 0; i < tmpl.length; i++) {
      const [ux, uy] = tmpl[i];
      ring.push(v3(ux * s.rx, s.cy + (uy >= 0 ? s.ryTop : s.ryBot) * uy, s.z));
    }
    return ring;
  }), 38);
  paintVertices(fuseGeo, (x, y, z) => {
    if (Math.abs(z - 6.47) < 0.035) return 0x6b7784;
    if (z > 6.47) return COL.radome;
    const cy = stationAt(FST, z).cy;
    if (y < cy - 0.28) return COL.belly;
    if (y > cy + 0.36) return COL.top;
    return COL.side;
  });
  body.addRaw(fuseGeo, null);

  // Panel accent stripes & pitot/static ports along nose chine
  for (const side of [1, -1]) {
    body.add(box(0.03, 0.035, 3.2), COL.darkTrim, side * 0.96, -0.24, 5.1, 0, side * -0.14, 0);
    // Aft boat-tail metallic deck between nozzles
  }
  // Narrow center boat-tail fairing strictly between the two nozzle bores (|x| <= 0.30)
  const boatTail = loftSafe([
    circleRingZ(0, -0.02, -7.10, 0.30, 20),
    circleRingZ(0, -0.04, -7.95, 0.29, 20),
    circleRingZ(0, -0.05, -8.42, 0.24, 20)
  ], 34, { capEnd: false });
  body.addRaw(boatTail, 0x606974);

  // ---- 2. Bubble canopy & cockpit interior ----
  const CAN_ST = [
    { z: 6.44, rx: 0.30, cy: 0.63, ry: 0.20 },
    { z: 6.05, rx: 0.45, cy: 0.70, ry: 0.30 },
    { z: 5.50, rx: 0.55, cy: 0.76, ry: 0.44 },
    { z: 4.80, rx: 0.60, cy: 0.80, ry: 0.51 },
    { z: 4.00, rx: 0.60, cy: 0.80, ry: 0.52 },
    { z: 3.30, rx: 0.56, cy: 0.78, ry: 0.47 },
    { z: 2.80, rx: 0.44, cy: 0.74, ry: 0.36 },
    { z: 2.58, rx: 0.30, cy: 0.70, ry: 0.24 }
  ];
  const canRings = CAN_ST.map((s) => {
    const ring = [];
    for (let i = 0; i < 20; i++) {
      const th = (i / 20) * TAU;
      ring.push(v3(s.rx * Math.cos(th), s.cy + s.ry * Math.sin(th), s.z));
    }
    return ring;
  });
  const canopyGeo = loftSafe(canRings, 30);
  const canopyMesh = new THREE.Mesh(canopyGeo, mats.canopyMat);
  canopyMesh.castShadow = false;
  canopyMesh.receiveShadow = true;
  const canopy = new THREE.Group();
  canopy.add(canopyMesh);
  group.add(canopy);
  parts.canopy = canopy;
  parts.canopyMesh = canopyMesh;

  // Canopy frame bows, windscreen ring, sill rails & aft fairing
  addCanopyBow(body, 6.07, 0.452, 0.70, 0.302, 0.026, COL.top);
  addCanopyBow(body, 4.55, 0.602, 0.80, 0.514, 0.016, COL.top);
  addCanopyBow(body, 2.82, 0.442, 0.74, 0.362, 0.025, COL.top);
  for (let i = 0; i < CAN_ST.length - 1; i++) {
    const a = CAN_ST[i], b = CAN_ST[i + 1];
    for (const sx of [1, -1]) {
      body.add(strutGeo(v3(sx * a.rx * 0.98, a.cy + a.ry * 0.16, a.z), v3(sx * b.rx * 0.98, b.cy + b.ry * 0.16, b.z), 0.022, 0.022, 8), COL.top);
    }
  }
  const aftFair = loftSafe([
    circleRingZ(0, 0.70, 2.62, 0.34, 20),
    circleRingZ(0, 0.72, 2.10, 0.30, 20),
    circleRingZ(0, 0.74, 1.45, 0.24, 20)
  ], 32);
  body.addRaw(aftFair, COL.top);

  // Cockpit tub, instrument panel, ejection seat & pilot helmet (all inside glass envelope)
  body.add(box(0.80, 0.06, 2.30), 0x232930, 0, 0.36, 4.35);
  body.add(box(0.05, 0.42, 2.30), 0x2a313b, 0.38, 0.58, 4.35);
  body.add(box(0.05, 0.42, 2.30), 0x2a313b, -0.38, 0.58, 4.35);
  body.add(box(0.78, 0.44, 0.06), 0x252c35, 0, 0.60, 3.22);
  body.add(box(0.76, 0.20, 0.38), 0x1d232b, 0, 0.86, 5.35);
  body.add(box(0.20, 0.15, 0.02), 0x2d8a6c, -0.21, 0.86, 5.15);
  body.add(box(0.20, 0.15, 0.02), 0x2d8a6c, 0, 0.86, 5.15);
  body.add(box(0.20, 0.15, 0.02), 0x2d8a6c, 0.21, 0.86, 5.15);
  body.add(box(0.22, 0.16, 0.012), 0x2c5a52, 0, 0.98, 5.50, -0.22, 0, 0);
  body.add(chamferBox(0.50, 0.50, 0.44, 0.44, 0.10, 0.015), 0x2d343e, 0, 0.53, 3.92);
  body.add(box(0.44, 0.58, 0.10), 0x2b323c, 0, 0.86, 3.62, -0.18, 0, 0);
  body.add(box(0.28, 0.14, 0.12), 0x20262e, 0, 1.13, 3.56);
  body.add(box(0.16, 0.025, 0.025), COL.yellow, 0, 0.70, 4.12);
  body.add(box(0.38, 0.34, 0.24), 0x4f6247, 0, 0.74, 3.84);
  body.add(box(0.055, 0.28, 0.025), 0x9aa07c, -0.10, 0.94, 3.70, -0.18, 0, 0);
  body.add(box(0.055, 0.28, 0.025), 0x9aa07c, 0.10, 0.94, 3.70, -0.18, 0, 0);
  body.add(sph(0.145, 18, 14), 0xe4e8ee, 0, 1.01, 3.86);
  body.add(box(0.21, 0.095, 0.08), 0x141a24, 0, 1.02, 3.99);
  body.add(box(0.10, 0.085, 0.08), 0x8e98a4, 0, 0.94, 3.98);

  // ---- 3. Twin caret intakes with deep recessed dark ducts & splitter plates ----
  const itmpl = makeTemplate(0.62);
  for (const side of [1, -1]) {
    const makeIRing = (zB, cxAbs, rx, cy, ryT, ryB, sweep, scale = 1) => {
      const ring = [];
      for (let i = 0; i < itmpl.length; i++) {
        const ux = itmpl[i][0] * scale, uy = itmpl[i][1] * scale;
        const ry = uy >= 0 ? ryT : ryB;
        ring.push(v3(side * cxAbs + ux * rx, cy + uy * ry, zB + sweep * ux * side));
      }
      return ring;
    };
    const outerRings = [
      makeIRing(2.42, 1.35, 0.62, -0.30, 0.56, 0.58, -0.30, 1.0),
      makeIRing(1.40, 1.36, 0.70, -0.26, 0.64, 0.66, -0.18, 1.0),
      makeIRing(-0.50, 1.24, 0.88, -0.16, 0.78, 0.78, -0.05, 1.0),
      makeIRing(-2.60, 1.08, 0.98, -0.10, 0.86, 0.86, 0, 1.0)
    ];
    const housing = loftSafe(outerRings, 32, { capStart: false, capEnd: true });
    paintVertices(housing, (x, y) => (y > -0.1 ? COL.top : COL.side));
    body.addRaw(housing, null);

    const innerFront = makeIRing(2.44, 1.35, 0.62, -0.30, 0.56, 0.58, -0.30, 0.85);
    const lipCollar = loftSafe([outerRings[0], innerFront], 34, { capStart: false, capEnd: false });
    body.addRaw(lipCollar, COL.darkTrim);
    const tunnel = loftSafe([
      innerFront,
      makeIRing(1.90, 1.35, 0.62, -0.30, 0.56, 0.58, -0.12, 0.80),
      makeIRing(1.30, 1.35, 0.62, -0.30, 0.56, 0.58, 0, 0.72)
    ], 34, { capStart: false, capEnd: true, flip: true });
    body.addRaw(tunnel, COL.ductDark);

    // Splitter plate in gap between fuselage chine (x~0.76) and inner lip (x~0.82)
    body.add(box(0.024, 0.76, 1.00), COL.darkTrim, side * 0.79, -0.22, 2.12, 0, side * 0.14, 0);
  }

  // Twin engine nacelle bodies behind intake backplates (z <= 1.15, never intruding into ducts)
  for (const side of [1, -1]) {
    const nst = [
      { z: 1.15, cx: 1.08, cy: -0.06, rx: 0.90, ry: 1.02 },
      { z: 0.20, cx: 1.08, cy: -0.06, rx: 0.96, ry: 1.12 },
      { z: -1.60, cx: 1.04, cy: -0.05, rx: 0.96, ry: 1.12 },
      { z: -3.80, cx: 0.98, cy: -0.03, rx: 0.88, ry: 1.00 },
      { z: -6.00, cx: 0.90, cy: -0.04, rx: 0.78, ry: 0.82 },
      { z: -7.75, cx: 0.84, cy: -0.05, rx: 0.68, ry: 0.68 }
    ];
    const nGeo = loftSafe(nst.map((s) => ellipseRingZ(side * s.cx, s.cy, s.z, s.rx, s.ry, 24)), 34);
    paintVertices(nGeo, (x, y, z) => {
      void z;
      return y < -0.42 ? COL.belly : y > 0.42 ? COL.top : COL.side;
    });
    body.addRaw(nGeo, null);
  }

  // ---- 4. LEX & fixed inner wing gloves (thick airfoil lofts) ----
  const LEX_ST = [
    { x: 0.80, y: 0.22, leZ: 5.35, chord: 2.5, halfT: 0.13, twist: 0 },
    { x: 1.45, y: 0.14, leZ: 4.10, chord: 3.8, halfT: 0.17, twist: 0 },
    { x: 2.30, y: 0.04, leZ: 2.60, chord: 4.4, halfT: 0.22, twist: 0 },
    { x: 3.11, y: -0.08, leZ: 1.18, chord: 3.95, halfT: 0.26, twist: 0 }
  ];
  const INW_ST = [
    { x: 1.98, y: -0.10, leZ: 2.60, chord: 4.75, halfT: 0.52, twist: 0 },
    { x: 2.50, y: -0.10, leZ: 1.95, chord: 4.65, halfT: 0.42, twist: 0 },
    { x: 3.11, y: -0.08, leZ: 1.15, chord: 3.92, halfT: 0.25, twist: 0 }
  ];
  const paintWingGeo = (g) => paintVertices(g, (x, y, z) => {
    void x; void z;
    return y > -0.08 ? COL.top : COL.belly;
  });
  for (const side of [1, -1]) {
    const lexSt = side === 1 ? LEX_ST : mirrorStationsX(LEX_ST);
    const inwSt = side === 1 ? INW_ST : mirrorStationsX(INW_ST);
    body.addRaw(paintWingGeo(wingLoft(lexSt, 18, 24)), null);
    body.addRaw(paintWingGeo(wingLoft(inwSt, 20, 24)), null);
    addWingLine(body, inwSt, side === 1 ? 2.05 : -3.02, side === 1 ? 3.02 : -2.05, 0.76, 0.035, COL.panelLine, 0.014, true);
    // Dark wheel-well bay recess under engine nacelle housing main gear strut top
    body.add(box(0.52, 0.10, 1.28), COL.bayDark, side * 1.70, -0.94, 0.35);
    // Inner wing dry pylon rail outboard of main gear
    body.add(extrudeProfileZY([[ 0.1, 0 ], [ -1.3, 0 ], [ -1.1, -0.30 ], [ -0.1, -0.32 ]], 0.09, 0.012), COL.side, side * 2.42, -0.52, -0.3);
  }

  // ---- 5. Outer folding wing panels (local origin at fold hinge x=±3.1) ----
  const OW_L_ST = [
    { x: 0.02, y: 0, leZ: 1.15, chord: 3.90, halfT: 0.24, twist: 0 },
    { x: 1.20, y: 0.03, leZ: 0.22, chord: 3.05, halfT: 0.18, twist: -0.01 },
    { x: 2.50, y: 0.06, leZ: -0.75, chord: 2.15, halfT: 0.13, twist: -0.025 },
    { x: 3.55, y: 0.09, leZ: -1.46, chord: 1.42, halfT: 0.095, twist: -0.04 },
    { x: 3.70, y: 0.10, leZ: -1.56, chord: 1.32, halfT: 0.085, twist: -0.04 }
  ];
  const hingeY = -0.08;
  for (const side of [1, -1]) {
    const wg = new THREE.Group();
    wg.position.set(side * 3.1, hingeY, 0);
    const wcol = new PartCollector();
    const ost = side === 1 ? OW_L_ST : mirrorStationsX(OW_L_ST);
    wcol.addRaw(paintWingGeo(wingLoft(ost, 20, 24)), null);
    addWingLine(wcol, ost, side === 1 ? 0.25 : -3.45, side === 1 ? 3.45 : -0.25, 0.74, 0.03, COL.panelLine, 0.012, true);

    // Fold hinge lugs & actuator fairing
    for (const hz of [0.65, -0.35, -1.45]) {
      wcol.add(box(0.16, 0.11, 0.22), COL.steel, side * 0.04, -0.02, hz);
    }
    wcol.add(box(0.12, 0.10, 2.2), COL.darkTrim, side * 0.05, -0.03, -0.45);

    // Underwing pylon + air-to-air missile (folds with outer panel)
    wcol.add(extrudeProfileZY([[ 0.42, -0.10 ], [ -1.35, -0.12 ], [ -1.20, -0.50 ], [ 0.05, -0.54 ], [ 0.42, -0.28 ]], 0.11, 0.014), COL.side, side * 1.50, 0, 0);
    wcol.add(box(0.26, 0.05, 0.08), COL.darkSteel, side * 1.50, -0.49, -0.02);
    wcol.add(box(0.26, 0.05, 0.08), COL.darkSteel, side * 1.50, -0.49, -0.88);
    wcol.add(box(0.09, 0.06, 1.75), COL.steel, side * 1.50, -0.53, -0.42);
    addMissile(wcol, { x: side * 1.50, y: -0.66, z: -0.40, length: 3.05, radius: 0.105, finSpan: 0.24, bodyColor: COL.missBody, seekerColor: COL.missSeeker });

    // Wingtip launch rail + wingtip missile
    wcol.add(box(0.11, 0.12, 2.30), COL.side, side * 3.46, -0.01, -1.95);
    wcol.add(box(0.13, 0.06, 0.24), COL.darkSteel, side * 3.46, -0.02, -0.86);
    wcol.add(box(0.13, 0.06, 0.24), COL.darkSteel, side * 3.46, -0.02, -3.04);
    addMissile(wcol, { x: side * 3.46, y: -0.17, z: -1.95, length: 2.95, radius: 0.10, finSpan: 0.24, bodyColor: COL.missGrey, seekerColor: 0xe8edf2, bandColor: COL.yellow });

    wg.add(wcol.mesh(mats.bodyMat));
    // Wingtip navigation light on folding tip: port RED (+X), starboard GREEN (-X)
    const navCol = new PartCollector();
    navCol.add(sph(0.048, 12, 8), side === 1 ? COL.red : COL.green, side * 3.53, 0.13, -1.32);
    wg.add(navCol.mesh(mats.lightsMat, false, false));
    group.add(wg);
    if (side === 1) parts.wingL = wg; else parts.wingR = wg;
  }

  // ---- 6. Twin outward-canted vertical tails (20 deg) ----
  const decalGroup = new THREE.Group();
  const decalAssets = createDecalAssets(code, '#c82822', '#244a78');
  const decalMat = decalAssets.material;
  parts.decalGroup = decalGroup;
  group.add(decalGroup);

  const finProf = [[ 0.0, 0.0 ], [ -3.35, -0.05 ], [ -3.60, 2.82 ], [ -1.88, 2.92 ], [ 0.28, 0.36 ]];
  const rudderProf = [[ -2.72, 0.18 ], [ -3.30, 0.06 ], [ -3.55, 2.78 ], [ -2.95, 2.80 ]];
  const bandProf = [[ -0.55, 2.45 ], [ -3.42, 2.42 ], [ -3.46, 2.68 ], [ -0.78, 2.72 ]];
  for (const side of [1, -1]) {
    const bx = side * 1.45, by = 0.72, bz = -4.55, rz = -side * 20 * DEG;
    const fc = new PartCollector();
    fc.add(extrudeProfileZY(finProf, 0.14, 0.018), COL.top);
    fc.add(extrudeProfileZY(rudderProf, 0.15, 0.008), COL.side);
    fc.add(extrudeProfileZY(bandProf, 0.155, 0.006), COL.starBandBlue);
    fc.add(extrudeProfileZY([[ 0.45, 0.0 ], [ -1.2, 0.0 ], [ -1.6, 0.42 ], [ 0.1, 0.35 ]], 0.34, 0.03), COL.side, 0, -0.05, 0);
    fc.add(extrudeProfileZY([[ -1.80, 2.88 ], [ -3.55, 2.78 ], [ -3.52, 2.98 ], [ -1.86, 3.06 ]], 0.17, 0.02), COL.darkTrim);
    body.addCollector(fc, bx, by, bz, 0, 0, rz);

    const M = makeMatrix(bx, by, bz, 0, 0, rz);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, rz));
    const nOut = v3(side, 0, 0).applyQuaternion(q).normalize();
    const placeFinDecal = (w, h, rect, yl, zl) => {
      const p = v3(side * 0.07, yl, zl).applyMatrix4(M).addScaledVector(nOut, 0.036);
      addFlatDecal(decalGroup, decalMat, w, h, rect, p, nOut);
    };
    placeFinDecal(1.75, 0.52, UV_FLASH, 0.36, -1.85);
    placeFinDecal(0.88, 0.88, UV_STAR, 1.12, -1.85);
    placeFinDecal(1.30, 0.62, UV_CODE, 2.02, -2.15);
  }

  // ---- 7. Twin turkey-feather nozzles, inner tunnels & tail stinger ----
  const nozzleY = -0.05, nozzleExitZ = -8.60, nozSpace = 0.82;
  for (const side of [1, -1]) {
    const nx = side * nozSpace, ny = nozzleY;
    const shroud = loftSafe([
      circleRingZ(nx, ny, -7.30, 0.72, 24),
      circleRingZ(nx, ny, -7.95, 0.67, 24),
      circleRingZ(nx, ny, -8.30, 0.635, 24)
    ], 34, { capStart: false, capEnd: false });
    body.addRaw(shroud, COL.darkTrim);
    // Deep dark inner nozzle tunnel (concave void -> flip normals inward) + back turbine face
    body.add(cyl(0.44, 0.46, 0.30, 20), COL.nozIn, nx, ny, -7.85, Math.PI / 2, 0, 0);
    body.addRaw(loftSafe([
      circleRingZ(nx, ny, nozzleExitZ + 0.01, 0.49, 24),
      circleRingZ(nx, ny, -8.28, 0.455, 24),
      circleRingZ(nx, ny, -8.01, 0.42, 24)
    ], 36, { capStart: false, capEnd: true, flip: true }), 0x1d2026);
    body.add(cyl(0.43, 0.43, 0.04, 20), 0x252930, nx, ny, -8.03, Math.PI / 2, 0, 0);
    // Exhaust centerbody plug cone recessed ~0.18m inside exit plane (tip toward -Z aft)
    body.add(cyl(0.04, 0.22, 0.37, 16), 0x2e3138, nx, ny, -8.235, -Math.PI / 2, 0, 0);
    body.add(cyl(0.645, 0.665, 0.20, 24, true), COL.nozB, nx, ny, -8.14, Math.PI / 2, 0, 0);
    for (let k = 0; k < 16; k++) {
      const phi = (k / 16) * TAU;
      const c = Math.cos(phi), s = Math.sin(phi);
      const pF = v3(nx + 0.63 * c, ny + 0.63 * s, -8.10);
      const pR = v3(nx + 0.495 * c, ny + 0.495 * s, -8.62);
      body.addRaw(boxBetweenZ(pF, pR, 0.255, 0.034, v3(c, s, 0)), k % 2 === 0 ? COL.nozA : COL.nozB);
    }
  }
  const stinger = loftSafe([
    circleRingZ(0, 0.08, -7.45, 0.36, 20),
    circleRingZ(0, 0.03, -8.60, 0.21, 20),
    circleRingZ(0, -0.02, -9.28, 0.09, 20),
    circleRingZ(0, -0.04, -9.50, 0.035, 20)
  ], 32);
  body.addRaw(stinger, COL.side);

  // ---- 8. Afterburner flames (merged single additive vertex-colored mesh) ----
  const afterburner = new THREE.Group();
  afterburner.position.set(0, nozzleY, nozzleExitZ);
  const abCol = new PartCollector();
  for (const side of [1, -1]) {
    const outerG = makeFlameGeo(4.25, 0.45, [[0, 0xffc478], [0.22, 0xff7a24], [0.58, 0xd92c12], [1, 0x070100]], 22, 20, 0.09);
    outerG.translate(side * nozSpace, 0, 0);
    abCol.addRaw(outerG, null);
    const coreG = makeFlameGeo(2.55, 0.27, [[0, 0xe8fbff], [0.30, 0x7cd4ff], [0.72, 0x1c58c8], [1, 0x000000]], 16, 18, 0.06);
    coreG.translate(side * nozSpace, 0, 0);
    abCol.addRaw(coreG, null);
  }
  const abMesh = new THREE.Mesh(abCol.geo(), mats.afterburnerMat);
  abMesh.castShadow = false;
  abMesh.receiveShadow = false;
  afterburner.add(abMesh);
  group.add(afterburner);
  parts.afterburner = afterburner;

  // ---- 9. All-moving stabilators ----
  const stabGroup = new THREE.Group();
  const stabY = -0.18, stabZ = -6.20;
  stabGroup.position.set(0, stabY, stabZ);
  const STB_L = [
    { x: 0.85, y: -0.18, leZ: -5.35, chord: 2.75, halfT: 0.16, twist: 0 },
    { x: 2.30, y: -0.22, leZ: -6.15, chord: 2.15, halfT: 0.12, twist: -0.01 },
    { x: 3.85, y: -0.26, leZ: -7.00, chord: 1.45, halfT: 0.07, twist: -0.02 }
  ];
  const stCol = new PartCollector();
  for (const sArr of [STB_L, mirrorStationsX(STB_L)]) {
    const g = wingLoft(sArr, 18, 24);
    g.translate(0, -stabY, -stabZ);
    stCol.addRaw(paintWingGeo(g), null);
  }
  stabGroup.add(stCol.mesh(mats.bodyMat));
  group.add(stabGroup);
  parts.stabGroup = stabGroup;

  // ---- 10. Landing gear, hook ----
  const mainGearZ = 0.35, mainGearX = 1.70, mainGearRetractLift = 1.62;
  const gearMain = new THREE.Group();
  const gmCol = new PartCollector();
  for (const side of [1, -1]) {
    buildMainGearLeg(gmCol, { x: side * mainGearX, z: mainGearZ, wheelBottomY, R: 0.40, tireW: 0.26, legTopY: -1.02, sideSign: side });
  }
  gearMain.add(gmCol.mesh(mats.bodyMat));
  group.add(gearMain);
  parts.gearMain = gearMain;

  const noseGearZ = 4.90, trunnionY = 0.55;
  const gearNose = buildNoseGearAssembly(mats, {
    wheelBottomY, noseGearZ, trunnionY, axleR: 0.29, halfTrack: 0.23, tireW: 0.16, bodyColor: COL.side, launchBar: true
  });
  group.add(gearNose);
  parts.gearNose = gearNose;

  const hookBuilt = buildHookAssembly(mats, { wheelBottomY, pivotY: -0.68, pivotZ: -6.85, tipZ: -8.20, bodyColor: COL.side });
  group.add(hookBuilt.hook);
  parts.hook = hookBuilt.hook;

  // ---- 11. Root lights, decals, dummy groups & body mesh ----
  const lightsMesh = buildLightsMesh([
    { x: 0, y: 0.06, z: -9.44, r: 0.045, color: COL.white },
    { x: 0, y: 1.13, z: -1.80, r: 0.06, color: COL.red },
    { x: 0, y: -1.06, z: 1.90, r: 0.045, color: COL.white },
    { x: 1.62, y: 0.92, z: -3.0, r: 0.04, color: COL.white },
    { x: -1.62, y: 0.92, z: -3.0, r: 0.04, color: COL.white }
  ], mats);
  group.add(lightsMesh);

  // Nose side modex codes & fuselage side stars (conformal curved decals)
  addHullDecal(decalGroup, decalMat, FST, tmpl, 7.72, 6.32, 0.04 * Math.PI, 0.34 * Math.PI, UV_CODE, 0.045);
  addHullDecal(decalGroup, decalMat, FST, tmpl, 6.32, 7.72, 0.96 * Math.PI, 0.66 * Math.PI, UV_CODE, 0.045);
  addHullDecal(decalGroup, decalMat, FST, tmpl, 5.28, 4.36, 0.08 * Math.PI, 0.27 * Math.PI, UV_STAR, 0.045);
  addHullDecal(decalGroup, decalMat, FST, tmpl, 4.36, 5.28, 0.92 * Math.PI, 0.73 * Math.PI, UV_STAR, 0.045);
  // Inner wing upper red stars (on non-folding gloves)
  addWingDecal(decalGroup, decalMat, INW_ST, 2.08, 3.06, -0.95, 0.25, UV_STAR, 0.055);
  addWingDecal(decalGroup, decalMat, mirrorStationsX(INW_ST), -3.06, -2.08, -0.95, 0.25, UV_STAR, 0.055);

  parts.rotor = dummyGroup(group);
  parts.tailRotor = dummyGroup(group);
  parts.rotorBlur = dummyGroup(group);
  parts.propL = dummyGroup(group);
  parts.propR = dummyGroup(group);
  parts.radome = dummyGroup(group);

  const bodyMesh = body.mesh(mats.bodyMat);
  group.add(bodyMesh);
  const maxBodyY = bodyMesh.geometry.boundingBox.max.y;

  const hookTipLocal = v3(0, wheelBottomY + 0.14, -8.20);
  const dims = {
    length: 18.60,
    span: 13.66,
    spanFolded: 6.4,
    wheelBottomY,
    noseGearZ,
    mainGearZ,
    mainGearX,
    mainGearRetractLift,
    hookTipLocal,
    nozzleLeftLocal: v3(nozSpace, nozzleY, nozzleExitZ),
    nozzleRightLocal: v3(-nozSpace, nozzleY, nozzleExitZ),
    tailHeight: maxBodyY - wheelBottomY,
    bellyClearanceY: -0.92,
    maxFoldAngle: MAX_FOLD
  };
  const rig = {
    isHeli: false,
    trunnionY,
    noseGearZ,
    hookAngleDown: hookBuilt.alphaDown,
    hookAngleStow: hookBuilt.alphaStow
  };
  return { group, parts, dims, rig };
}

function ellipseRingZ(cx, cy, z, rx, ry, m = 24) {
  const ring = [];
  for (let i = 0; i < m; i++) {
    const a = (i / m) * TAU;
    ring.push(v3(cx + rx * Math.cos(a), cy + ry * Math.sin(a), z));
  }
  return ring;
}

function ringFromTmpl(st, tmpl) {
  const ring = [];
  for (let i = 0; i < tmpl.length; i++) {
    const ux = tmpl[i][0], uy = tmpl[i][1];
    ring.push(v3((st.cx || 0) + ux * st.rx, (st.cy || 0) + (uy >= 0 ? st.ryTop : st.ryBot) * uy, st.z));
  }
  return ring;
}

function buildPropBlade() {
  const st = [
    { x: 0.30, y: 0, leZ: 0, chord: 0.34, halfT: 0.024, twist: 36 * DEG },
    { x: 0.55, y: 0.01, leZ: 0, chord: 0.44, halfT: 0.024, twist: 32 * DEG },
    { x: 1.00, y: 0.04, leZ: 0, chord: 0.48, halfT: 0.022, twist: 26 * DEG },
    { x: 1.50, y: 0.09, leZ: 0, chord: 0.44, halfT: 0.019, twist: 21 * DEG },
    { x: 1.79, y: 0.13, leZ: 0, chord: 0.38, halfT: 0.016, twist: 17 * DEG },
    { x: 1.795, y: 0.13, leZ: 0, chord: 0.38, halfT: 0.016, twist: 17 * DEG },
    { x: 2.04, y: 0.16, leZ: 0, chord: 0.30, halfT: 0.012, twist: 15 * DEG },
    { x: 2.06, y: 0.165, leZ: 0, chord: 0.22, halfT: 0.010, twist: 15 * DEG }
  ];
  // Build custom ring in YZ plane around radial X axis with pitch twist around X
  const m = 14;
  const rings = st.map((s) => {
    const ring = [];
    const ct = Math.cos(s.twist), stw = Math.sin(s.twist);
    for (let k = 0; k < m; k++) {
      const th = (k / m) * TAU;
      const u = 0.5 * (1 - Math.cos(th));
      const side = Math.sin(th);
      const sc = (0.5 - u) * s.chord;
      const tt = side * s.halfT * 2.2;
      // LE forward (+Z), chord rotated by pitch twist around radial X
      const dy = sc * stw + tt * ct;
      const dz = sc * ct - tt * stw;
      ring.push(v3(s.x, s.y + dy, dz));
    }
    return ring;
  });
  const g = loftSafe(rings, 32);
  paintVertices(g, (x, y, z) => {
    if (x >= 1.795) return COL.yellow;
    if (y > 0.03 && z > 0.02) return 0x3a434e;
    return 0x262c34;
  });
  return g;
}

function buildAew(mats, code) {
  const group = new THREE.Group();
  group.name = `aew-${code}`;
  const parts = {};
  const body = new PartCollector();
  const wheelBottomY = -2.35;
  const tmpl = makeTemplate(0.16);

  const decalGroup = new THREE.Group();
  const decalAssets = createDecalAssets(code, '#c82822', '#244a78');
  const decalMat = decalAssets.material;
  parts.decalGroup = decalGroup;
  group.add(decalGroup);

  // ---- 1. Chubby smooth fuselage ----
  const AST_BASE = [
    { z: 8.70, cy: -0.05, rx: 0.035, ryTop: 0.035, ryBot: 0.035 },
    { z: 8.30, cy: -0.06, rx: 0.42, ryTop: 0.40, ryBot: 0.38 },
    { z: 7.60, cy: -0.05, rx: 0.82, ryTop: 0.78, ryBot: 0.72 },
    { z: 6.60, cy: 0.00, rx: 1.15, ryTop: 1.08, ryBot: 0.98 },
    { z: 5.40, cy: 0.05, rx: 1.36, ryTop: 1.25, ryBot: 1.15 },
    { z: 3.50, cy: 0.08, rx: 1.52, ryTop: 1.38, ryBot: 1.28 },
    { z: 0.50, cy: 0.08, rx: 1.56, ryTop: 1.42, ryBot: 1.30 },
    { z: -2.00, cy: 0.08, rx: 1.50, ryTop: 1.38, ryBot: 1.26 },
    { z: -4.50, cy: 0.12, rx: 1.22, ryTop: 1.16, ryBot: 1.08 },
    { z: -6.50, cy: 0.18, rx: 0.82, ryTop: 0.82, ryBot: 0.80 },
    { z: -8.20, cy: 0.22, rx: 0.36, ryTop: 0.36, ryBot: 0.34 },
    { z: -8.70, cy: 0.24, rx: 0.035, ryTop: 0.035, ryBot: 0.035 }
  ];
  const AST = insertZStations(AST_BASE, [8.16, 8.10]);
  const fuseGeo = loftSafe(AST.map((s) => ringFromTmpl(s, tmpl)), 36);
  paintVertices(fuseGeo, (x, y, z) => {
    if (z > 8.13) return 0x4f5b68;
    const cy = stationAt(AST, z).cy;
    if (y < cy - 0.52) return 0xb4bec9;
    if (y > cy + 0.45) return 0xd8e0e8;
    return 0xc6cfd9;
  });
  body.addRaw(fuseGeo, null);

  // Dorsal wing carry-through fairing & avionics blade antennas / fuselage band
  body.add(extrudeProfileZY([[ -3.2, 0 ], [ 2.8, 0 ], [ 2.1, 0.42 ], [ -2.4, 0.46 ]], 2.2, 0.06), 0xc6cfd9, 0, 1.18, 0);
  for (const bz of [-3.1, -1.6, 3.4]) {
    body.add(extrudeProfileZY([[ 0.28, 0 ], [ -0.28, 0 ], [ -0.12, 0.32 ], [ 0.08, 0.32 ]], 0.04, 0.005), COL.darkTrim, 0, -1.20, bz);
  }
  // Port cargo door outline on fuselage side (thin conformal trim strips)
  for (const [za, zb, ta, tb] of [
    [-0.9, 0.6, 0.06 * Math.PI, 0.09 * Math.PI],
    [-0.9, 0.6, 0.44 * Math.PI, 0.47 * Math.PI],
    [-0.9, -0.84, 0.09 * Math.PI, 0.44 * Math.PI],
    [0.54, 0.6, 0.09 * Math.PI, 0.44 * Math.PI]
  ]) {
    body.addRaw(hullPatchGeo(AST, tmpl, za, zb, ta, tb, 4, 3, 0.018), COL.darkTrim);
  }

  // ---- 2. Cockpit window band (merged curved canopyMat panes) + cockpit interior ----
  const canCol = new PartCollector();
  const winSpecs = [
    [6.75, 7.55, 0.24 * Math.PI, 0.38 * Math.PI],
    [6.75, 7.50, 0.40 * Math.PI, 0.495 * Math.PI],
    [6.75, 7.50, 0.505 * Math.PI, 0.60 * Math.PI],
    [6.75, 7.55, 0.62 * Math.PI, 0.76 * Math.PI],
    [5.75, 6.62, 0.10 * Math.PI, 0.23 * Math.PI],
    [5.75, 6.62, 0.77 * Math.PI, 0.90 * Math.PI]
  ];
  for (const [z0, z1, t0, t1] of winSpecs) {
    canCol.addRaw(hullPatchGeo(AST, tmpl, z0, z1, t0, t1, 6, 4, 0.028), null);
  }
  const canopyMesh = new THREE.Mesh(canCol.geo(), mats.canopyMat);
  canopyMesh.castShadow = false;
  canopyMesh.receiveShadow = true;
  const canopy = new THREE.Group();
  canopy.add(canopyMesh);
  group.add(canopy);
  parts.canopy = canopy;
  parts.canopyMesh = canopyMesh;

  body.add(box(1.7, 0.06, 2.2), 0x232930, 0, 0.16, 6.35);
  for (const sx of [0.38, -0.38]) {
    body.add(box(0.44, 0.10, 0.44), 0x2d343e, sx, 0.30, 6.15);
    body.add(box(0.42, 0.58, 0.10), 0x2b323c, sx, 0.60, 5.94, -0.16, 0, 0);
    body.add(box(0.30, 0.36, 0.24), 0x4f6247, sx, 0.56, 6.18);
    body.add(sph(0.13, 14, 10), 0xe4e8ee, sx, 0.84, 6.22);
    body.add(box(0.18, 0.08, 0.06), 0x141a24, sx, 0.85, 6.33);
  }

  // ---- 3. Radome support struts & rotating radome Group ----
  for (const sx of [1, -1]) {
    body.add(strutGeo(v3(sx * 0.55, 1.25, 1.45), v3(sx * 0.75, 2.82, 0.55), 0.11, 0.13, 12), COL.side);
    body.add(strutGeo(v3(sx * 0.55, 1.25, -2.15), v3(sx * 0.75, 2.82, -1.05), 0.11, 0.13, 12), COL.side);
    body.add(strutGeo(v3(sx * 0.62, 1.85, 1.0), v3(sx * 0.68, 1.85, -1.5), 0.06, 0.06, 10), COL.darkTrim);
  }
  body.add(extrudeProfileZY([[ 1.5, 0 ], [ -2.3, 0 ], [ -1.35, 1.42 ], [ 0.65, 1.42 ]], 0.42, 0.03), COL.side, 0, 1.36, 0);

  const radome = new THREE.Group();
  radome.position.set(0, 3.2, -0.3);
  const rcol = new PartCollector();
  const radRings = [];
  const ys = [-0.42, -0.38, -0.30, -0.18, 0, 0.18, 0.30, 0.38, 0.42];
  for (const y of ys) {
    const r = 3.65 * (0.50 + 0.50 * Math.cos((y / 0.42) * (Math.PI * 0.5)));
    const ring = [];
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * TAU;
      ring.push(v3(r * Math.cos(a), y, r * Math.sin(a)));
    }
    radRings.push(ring);
  }
  const domeGeo = loftRings(radRings, 30);
  paintVertices(domeGeo, (x, y) => (y >= 0 ? 0xdde3ea : 0xc4ced9));
  rcol.addRaw(domeGeo, null);
  rcol.add(cyl(3.656, 3.656, 0.24, 64, true), 0x35506e, 0, 0, 0);
  rcol.add(cyl(3.652, 3.652, 0.03, 64, true), 0xf2f5f8, 0, 0.145, 0);
  rcol.add(cyl(3.652, 3.652, 0.03, 64, true), 0xf2f5f8, 0, -0.145, 0);
  rcol.add(cyl(0.52, 1.86, 0.07, 40), 0xdde3ea, 0, 0.435, 0);
  rcol.add(cyl(1.86, 0.52, 0.07, 40), 0xbfc9d4, 0, -0.435, 0);
  rcol.add(sph(0.30, 16, 10), 0xdde3ea, 0, 0.47, 0, 0, 0, 0, 1, 0.5, 1);
  // Asymmetric inspection hatch & strobe so Y rotation is visible
  rcol.add(box(0.24, 0.05, 0.34), 0x8c99a8, 1.45, 0.45, 0.2);
  rcol.add(box(0.18, 0.04, 0.26), 0x8c99a8, -1.1, -0.45, -0.3);
  radome.add(rcol.mesh(mats.bodyMat));
  group.add(radome);
  parts.radome = radome;

  // ---- 4. High mounted wing with fold hinges at x = ±4.2 ----
  const wingY = 1.35;
  const AW_IN_L = [
    { x: 1.10, y: 1.35, leZ: 2.85, chord: 4.05, halfT: 0.44, twist: 0 },
    { x: 2.70, y: 1.35, leZ: 2.66, chord: 3.80, halfT: 0.37, twist: 0 },
    { x: 4.20, y: 1.35, leZ: 2.45, chord: 3.50, halfT: 0.30, twist: 0 }
  ];
  const paintAewWing = (g) => paintVertices(g, (x, y) => (y > wingY - 0.02 ? 0xd8e0e8 : 0xb4bec9));
  for (const side of [1, -1]) {
    const inSt = side === 1 ? AW_IN_L : mirrorStationsX(AW_IN_L);
    body.addRaw(paintAewWing(wingLoft(inSt, 20, 24)), null);
    addWingLine(body, inSt, side === 1 ? 1.3 : -4.1, side === 1 ? 4.1 : -1.3, 0.74, 0.03, COL.panelLine, 0.012, true);

    const wg = new THREE.Group();
    wg.position.set(side * 4.2, wingY, 0);
    const OW = [
      { x: 0.03, y: 0, leZ: 2.45, chord: 3.50, halfT: 0.30, twist: 0 },
      { x: 2.60, y: 0.05, leZ: 1.72, chord: 2.90, halfT: 0.24, twist: -0.01 },
      { x: 5.20, y: 0.09, leZ: 0.98, chord: 2.28, halfT: 0.18, twist: -0.02 },
      { x: 7.65, y: 0.13, leZ: 0.25, chord: 1.68, halfT: 0.12, twist: -0.03 },
      { x: 7.80, y: 0.13, leZ: 0.20, chord: 1.64, halfT: 0.11, twist: -0.03 }
    ];
    const ost = side === 1 ? OW : mirrorStationsX(OW);
    const wcol = new PartCollector();
    wcol.addRaw(paintAewWing(wingLoft(ost, 20, 24)), null);
    addWingLine(wcol, ost, side === 1 ? 0.3 : -7.5, side === 1 ? 7.5 : -0.3, 0.74, 0.03, COL.panelLine, 0.012, true);
    for (const hz of [1.8, 0.2, -0.8]) {
      wcol.add(box(0.18, 0.11, 0.24), COL.steel, side * 0.05, -0.02, hz);
    }
    // Flap track canoe fairings under outer trailing edge
    for (const fx of [2.1, 4.8]) {
      const st = wingSample(ost, side * fx);
      const zTe = st.leZ - st.chord + 0.15;
      wcol.add(cyl(0.09, 0.11, 1.25, 12), 0xb4bec9, side * fx, -0.24, zTe + 0.35, Math.PI / 2, 0, 0);
      wcol.add(cyl(0.03, 0.09, 0.35, 10), 0x9aa6b4, side * fx, -0.24, zTe - 0.45, -Math.PI / 2, 0, 0);
    }
    wg.add(wcol.mesh(mats.bodyMat));
    group.add(wg);
    if (side === 1) parts.wingL = wg; else parts.wingR = wg;
  }

  // ---- 5. Two turboprop nacelles at x = ±4.3 & 4-blade propeller Groups ----
  const nacelleY = 0.92, propZ = 3.85;
  for (const side of [1, -1]) {
    const cx = side * 4.3;
    const nacRings = [
      ellipseRingZ(cx, nacelleY, 3.50, 0.66, 0.66, 24),
      ellipseRingZ(cx, nacelleY, 3.28, 0.72, 0.72, 24),
      ellipseRingZ(cx, nacelleY, 2.20, 0.74, 0.74, 24),
      ellipseRingZ(cx, nacelleY, 0.50, 0.68, 0.68, 24),
      ellipseRingZ(cx, nacelleY, -1.20, 0.54, 0.54, 24),
      ellipseRingZ(cx, nacelleY, -1.90, 0.38, 0.38, 24)
    ];
    const nacGeo = loftSafe(nacRings, 34, { capStart: false, capEnd: true });
    paintVertices(nacGeo, (x, y, z) => {
      if (z > 3.30) return 0x2c333c;
      if (y < nacelleY - 0.2) return 0xaab5c2;
      return 0xd8e0e8;
    });
    body.addRaw(nacGeo, null);
    // Intake lip & recessed dark duct
    const innerLip = ellipseRingZ(cx, nacelleY, 3.52, 0.55, 0.55, 24);
    body.addRaw(loftSafe([nacRings[0], innerLip], 34, { capStart: false, capEnd: false }), 0x8d99a6);
    body.addRaw(loftSafe([
      innerLip,
      ellipseRingZ(cx, nacelleY, 3.10, 0.50, 0.50, 24),
      ellipseRingZ(cx, nacelleY, 2.75, 0.45, 0.45, 24)
    ], 34, { capStart: false, capEnd: true, flip: true }), COL.ductDark);
    // Lower oil cooler scoop & outer exhaust stack
    body.add(cyl(0.18, 0.22, 1.1, 14), 0x9aa6b4, cx, nacelleY - 0.62, 2.3, Math.PI / 2, 0, 0);
    body.add(cyl(0.14, 0.14, 0.04, 12), COL.nozIn, cx, nacelleY - 0.62, 2.86, Math.PI / 2, 0, 0);
    body.add(strutGeo(v3(side * 4.82, 1.12, 1.35), v3(side * 5.04, 1.22, 0.60), 0.17, 0.15, 14), COL.nozA);
    body.add(strutGeo(v3(side * 4.99, 1.205, 0.72), v3(side * 5.045, 1.222, 0.59), 0.115, 0.12, 12), COL.nozIn);

    // Propeller Group at (±4.3, nacelleY, propZ)
    const pg = new THREE.Group();
    pg.position.set(side * 4.3, nacelleY, propZ);
    const pcol = new PartCollector();
    pcol.add(cyl(0.015, 0.35, 0.95, 24), 0xe4eaf0, 0, 0, 0.15, Math.PI / 2, 0, 0);
    pcol.add(cyl(0.012, 0.065, 0.14, 16), 0x2a3038, 0, 0, 0.60, Math.PI / 2, 0, 0);
    pcol.add(cyl(0.36, 0.36, 0.12, 24), 0x4d5662, 0, 0, -0.04, Math.PI / 2, 0, 0);
    for (let k = 0; k < 4; k++) {
      const az = (k * Math.PI) / 2;
      const bg = buildPropBlade();
      bg.rotateZ(az);
      pcol.addRaw(bg, null);
      const bx = Math.cos(az) * 0.30, by = Math.sin(az) * 0.30;
      pcol.add(cyl(0.10, 0.12, 0.16, 12), 0x2f363f, bx, by, 0.0, 0, 0, az - Math.PI / 2);
    }
    pg.add(pcol.mesh(mats.bodyMat));
    group.add(pg);
    if (side === 1) parts.propL = pg; else parts.propR = pg;
  }

  // ---- 6. Signature 4-fin H-tail ----
  const ASTAB = [
    { x: -5.60, y: 1.36, leZ: -6.05, chord: 2.35, halfT: 0.12, twist: 0 },
    { x: -2.50, y: 1.36, leZ: -5.62, chord: 2.65, halfT: 0.19, twist: 0 },
    { x: 0.00, y: 1.36, leZ: -5.30, chord: 2.85, halfT: 0.23, twist: 0 },
    { x: 2.50, y: 1.36, leZ: -5.62, chord: 2.65, halfT: 0.19, twist: 0 },
    { x: 5.60, y: 1.36, leZ: -6.05, chord: 2.35, halfT: 0.12, twist: 0 }
  ];
  const hsGeo = wingLoft(ASTAB, 20, 24);
  paintVertices(hsGeo, (x, y) => (y > 1.36 ? 0xd8e0e8 : 0xb4bec9));
  body.addRaw(hsGeo, null);
  body.add(extrudeProfileZY([[ -4.9, 0.95 ], [ -8.35, 0.45 ], [ -8.3, 1.34 ], [ -5.4, 1.40 ]], 0.62, 0.04), 0xc6cfd9);

  const finSpecs = [
    { x: 2.0, h: 1.8, prof: [[ -5.55, 0 ], [ -8.25, 0 ], [ -8.35, 1.72 ], [ -6.65, 1.82 ], [ -5.30, 0.25 ]], thick: 0.11, cant: 5 * DEG, band: [[ -6.05, 1.48 ], [ -8.32, 1.46 ], [ -8.34, 1.68 ], [ -6.2, 1.70 ]] },
    { x: 5.4, h: 2.4, prof: [[ -6.05, 0 ], [ -8.40, 0 ], [ -8.45, 2.32 ], [ -6.95, 2.44 ], [ -5.80, 0.25 ]], thick: 0.12, cant: 4 * DEG, band: [[ -6.55, 2.02 ], [ -8.44, 2.0 ], [ -8.45, 2.26 ], [ -6.7, 2.30 ]] }
  ];
  for (const fs of finSpecs) {
    for (const side of [1, -1]) {
      const bx = side * fs.x, by = 1.36, rz = -side * fs.cant;
      const fc = new PartCollector();
      fc.add(extrudeProfileZY(fs.prof, fs.thick, 0.015), 0xd8e0e8);
      fc.add(extrudeProfileZY(fs.band, fs.thick + 0.012, 0.004), 0x2d527a);
      body.addCollector(fc, bx, by, 0, 0, 0, rz);

      const M = makeMatrix(bx, by, 0, 0, 0, rz);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, rz));
      const nOut = v3(side, 0, 0).applyQuaternion(q).normalize();
      const putD = (w, h, rect, yl, zl) => {
        const p = v3(side * (fs.thick * 0.5), yl, zl).applyMatrix4(M).addScaledVector(nOut, 0.034);
        addFlatDecal(decalGroup, decalMat, w, h, rect, p, nOut);
      };
      if (fs.x > 4) {
        putD(0.95, 0.95, UV_STAR, 1.35, -7.45);
        putD(1.65, 0.40, UV_FLASH, 0.42, -7.25);
      } else {
        putD(1.05, 0.50, UV_CODE, 1.05, -7.05);
      }
    }
  }

  // ---- 7. Main gear sponsons, landing gear, hook ----
  for (const side of [1, -1]) {
    const sponRings = [
      ellipseRingZ(side * 1.72, -0.74, 1.60, 0.56, 0.56, 20),
      ellipseRingZ(side * 1.78, -0.74, 0.60, 0.88, 0.92, 20),
      ellipseRingZ(side * 1.78, -0.74, -1.45, 0.88, 0.92, 20),
      ellipseRingZ(side * 1.70, -0.72, -2.65, 0.54, 0.58, 20)
    ];
    // Use explicit ryTop / ryBot asymmetric rings for exact clearance geometry
    const asymRings = [
      ellipseRingZ(side * 1.72, -0.74, 1.60, 0.56, 0.62, 20),
      (() => { const r = []; for (let i = 0; i < 20; i++) { const a = (i / 20) * TAU; r.push(v3(side * 1.78 + 0.88 * Math.cos(a), -0.74 + (Math.sin(a) >= 0 ? 0.92 : 0.70) * Math.sin(a), 0.60)); } return r; })(),
      (() => { const r = []; for (let i = 0; i < 20; i++) { const a = (i / 20) * TAU; r.push(v3(side * 1.78 + 0.88 * Math.cos(a), -0.74 + (Math.sin(a) >= 0 ? 0.92 : 0.70) * Math.sin(a), -1.45)); } return r; })(),
      ellipseRingZ(side * 1.70, -0.72, -2.65, 0.54, 0.56, 20)
    ];
    void sponRings;
    body.addRaw(loftSafe(asymRings, 32), 0xb4bec9);
    body.add(box(0.62, 0.10, 1.10), COL.bayDark, side * 2.25, -1.36, -0.35);
  }

  const mainGearZ = -0.35, mainGearX = 2.25, mainGearRetractLift = 1.31;
  const gearMain = new THREE.Group();
  const gmCol = new PartCollector();
  for (const side of [1, -1]) {
    buildMainGearLeg(gmCol, { x: side * mainGearX, z: mainGearZ, wheelBottomY, R: 0.42, tireW: 0.26, legTopY: -1.38, sideSign: side });
  }
  gearMain.add(gmCol.mesh(mats.bodyMat));
  group.add(gearMain);
  parts.gearMain = gearMain;

  const noseGearZ = 5.30, trunnionY = 0.65;
  const gearNose = buildNoseGearAssembly(mats, {
    wheelBottomY, noseGearZ, trunnionY, axleR: 0.30, halfTrack: 0.25, tireW: 0.18, bodyColor: COL.side, launchBar: true
  });
  group.add(gearNose);
  parts.gearNose = gearNose;

  const hookBuilt = buildHookAssembly(mats, { wheelBottomY, pivotY: -0.78, pivotZ: -6.0, tipZ: -7.85, bodyColor: COL.side });
  group.add(hookBuilt.hook);
  parts.hook = hookBuilt.hook;

  // ---- 8. Lights, fuselage/wing decals, dummy groups ----
  const lightsMesh = buildLightsMesh([
    { x: 4.08, y: 1.58, z: 2.38, r: 0.05, color: COL.red },
    { x: -4.08, y: 1.58, z: 2.38, r: 0.05, color: COL.green },
    { x: 0, y: 0.28, z: -8.62, r: 0.04, color: COL.white },
    { x: 0, y: 1.53, z: 2.60, r: 0.06, color: COL.red },
    { x: 0, y: -1.26, z: 1.20, r: 0.05, color: COL.red }
  ], mats);
  group.add(lightsMesh);

  addHullDecal(decalGroup, decalMat, AST, tmpl, 5.20, 3.30, 0.12 * Math.PI, 0.32 * Math.PI, UV_CODE, 0.045);
  addHullDecal(decalGroup, decalMat, AST, tmpl, 3.30, 5.20, 0.88 * Math.PI, 0.68 * Math.PI, UV_CODE, 0.045);
  addHullDecal(decalGroup, decalMat, AST, tmpl, -2.65, -3.75, 0.10 * Math.PI, 0.28 * Math.PI, UV_STAR, 0.045);
  addHullDecal(decalGroup, decalMat, AST, tmpl, -3.75, -2.65, 0.90 * Math.PI, 0.72 * Math.PI, UV_STAR, 0.045);
  addWingDecal(decalGroup, decalMat, AW_IN_L, 1.80, 3.25, 0.10, 1.40, UV_STAR, 0.055);
  addWingDecal(decalGroup, decalMat, mirrorStationsX(AW_IN_L), -3.25, -1.80, 0.10, 1.40, UV_STAR, 0.055);

  parts.stabGroup = dummyGroup(group);
  parts.afterburner = dummyGroup(group);
  parts.rotor = dummyGroup(group);
  parts.tailRotor = dummyGroup(group);
  parts.rotorBlur = dummyGroup(group);

  const bodyMesh = body.mesh(mats.bodyMat);
  group.add(bodyMesh);
  const bodyTopY = bodyMesh.geometry.boundingBox.max.y;

  const dims = {
    length: 17.40,
    span: 24.1,
    spanFolded: 8.6,
    wheelBottomY,
    noseGearZ,
    mainGearZ,
    mainGearX,
    mainGearRetractLift,
    hookTipLocal: v3(0, wheelBottomY + 0.14, -7.85),
    nozzleLeftLocal: v3(5.04, 1.22, 0.60),
    nozzleRightLocal: v3(-5.04, 1.22, 0.60),
    tailHeight: Math.max(bodyTopY, 3.72) - wheelBottomY,
    bellyClearanceY: -1.32,
    maxFoldAngle: MAX_FOLD
  };
  const rig = {
    isHeli: false,
    trunnionY,
    noseGearZ,
    hookAngleDown: hookBuilt.alphaDown,
    hookAngleStow: hookBuilt.alphaStow
  };
  return { group, parts, dims, rig };
}

function buildMainRotorBlade() {
  const rSt = [0.70, 0.85, 1.4, 2.4, 3.4, 4.4, 5.4, 6.4, 6.84, 6.844, 7.26, 7.264, 7.34, 7.344, 7.46, 7.464, 7.60];
  const cone = Math.tan(3 * DEG);
  const stations = rSt.map((r) => {
    const chord = r < 7.1 ? 0.52 - 0.10 * clamp((r - 0.85) / 6.25, 0, 1) : 0.42 - 0.08 * ((r - 7.1) / 0.5);
    return {
      x: r,
      y: (r - 0.68) * cone,
      leZ: chord * 0.3,
      chord,
      halfT: 0.028 - 0.006 * clamp((r - 0.85) / 6.75, 0, 1),
      twist: (10 - 7 * (r - 0.85) / 6.75) * DEG
    };
  });
  const g = wingLoft(stations, 14, 26);
  paintVertices(g, (x) => {
    if (x < 6.842) return 0x262b31;
    if (x < 7.262) return 0xe4e8ee;
    if (x < 7.342) return COL.yellow;
    if (x < 7.462) return 0x262b31;
    return 0xe4e8ee;
  });
  return g;
}

function addThinBoxOnHull(col, stations, tmpl, zA, zB, thA, thB, color, offset = 0.018) {
  col.addRaw(hullPatchGeo(stations, tmpl, zA, zB, thA, thB, 4, 3, offset), color);
}

function addHullDoorFrame(col, stations, tmpl, z0, z1, th0, th1, color) {
  const dz = 0.032, dth = 0.012 * Math.PI;
  addThinBoxOnHull(col, stations, tmpl, z0, z1, th0 - dth * 0.5, th0 + dth * 0.5, color);
  addThinBoxOnHull(col, stations, tmpl, z0, z1, th1 - dth * 0.5, th1 + dth * 0.5, color);
  addThinBoxOnHull(col, stations, tmpl, z0 - dz * 0.5, z0 + dz * 0.5, th0, th1, color);
  addThinBoxOnHull(col, stations, tmpl, z1 - dz * 0.5, z1 + dz * 0.5, th0, th1, color);
}

function buildHeli(mats, code) {
  const group = new THREE.Group();
  group.name = `heli-${code}`;
  const parts = {};
  const body = new PartCollector();
  const wheelBottomY = -1.95;
  const tmpl = makeTemplate(0.28);

  const decalGroup = new THREE.Group();
  const decalAssets = createDecalAssets(code, '#c82822', '#244a78');
  const decalMat = decalAssets.material;
  parts.decalGroup = decalGroup;
  group.add(decalGroup);

  // ---- 1. Boat-hull cabin fuselage & tapered tail boom ----
  const HST_BASE = [
    { z: 6.20, cy: -0.10, rx: 0.035, ryTop: 0.035, ryBot: 0.035 },
    { z: 5.80, cy: -0.12, rx: 0.42, ryTop: 0.38, ryBot: 0.34 },
    { z: 5.20, cy: -0.10, rx: 0.78, ryTop: 0.68, ryBot: 0.60 },
    { z: 4.30, cy: -0.05, rx: 1.06, ryTop: 0.96, ryBot: 0.82 },
    { z: 3.30, cy: 0.00, rx: 1.22, ryTop: 1.18, ryBot: 0.96 },
    { z: 2.00, cy: 0.02, rx: 1.30, ryTop: 1.28, ryBot: 1.00 },
    { z: 0.00, cy: 0.02, rx: 1.30, ryTop: 1.30, ryBot: 1.00 },
    { z: -1.60, cy: 0.04, rx: 1.24, ryTop: 1.22, ryBot: 0.96 },
    { z: -3.20, cy: 0.12, rx: 0.96, ryTop: 0.96, ryBot: 0.78 }
  ];
  const HST = insertZStations(HST_BASE, [5.62, 5.56]);
  const hullGeo = loftSafe(HST.map((s) => ringFromTmpl(s, tmpl)), 36);
  paintVertices(hullGeo, (x, y, z) => {
    if (z > 5.59) return 0x6b7784;
    const cy = stationAt(HST, z).cy;
    if (y < cy - 0.42) return 0x8796a6;
    if (y > cy + 0.42) return 0xcfd8e2;
    return 0xaebbc8;
  });
  body.addRaw(hullGeo, null);

  const BT = [
    { z: -2.80, cy: 0.25, rx: 0.92, ryTop: 0.90, ryBot: 0.80 },
    { z: -4.50, cy: 0.45, rx: 0.66, ryTop: 0.64, ryBot: 0.58 },
    { z: -6.50, cy: 0.72, rx: 0.44, ryTop: 0.44, ryBot: 0.40 },
    { z: -8.30, cy: 1.00, rx: 0.30, ryTop: 0.32, ryBot: 0.28 },
    { z: -9.20, cy: 1.18, rx: 0.12, ryTop: 0.12, ryBot: 0.12 }
  ];
  const btmpl = makeTemplate(0.10);
  const boomGeo = loftSafe(BT.map((s) => ringFromTmpl(s, btmpl)), 36);
  paintVertices(boomGeo, (x, y, z) => {
    const cy = stationAt(BT, z).cy;
    return y > cy + 0.12 ? 0xcfd8e2 : 0xaebbc8;
  });
  body.addRaw(boomGeo, null);

  // Swept vertical tail fin (aftmost root body z = -9.20) & squadron band
  const tailFinProf = [[ 0.3, 0 ], [ -1.6, 0.05 ], [ -1.55, 2.05 ], [ -0.65, 2.25 ], [ 0.45, 0.65 ]];
  const tfCol = new PartCollector();
  tfCol.add(extrudeProfileZY(tailFinProf, 0.14, 0.018), 0xcfd8e2);
  tfCol.add(extrudeProfileZY([[ -0.50, 1.78 ], [ -1.56, 1.76 ], [ -1.56, 2.02 ], [ -0.62, 2.10 ]], 0.152, 0.005), 0x2d527a);
  body.addCollector(tfCol, 0, 0.95, -7.60, 0, 0, 0);

  // Tail rotor gearbox support pylon on port side (x > 0)
  body.add(strutGeo(v3(0.0, 2.12, -8.25), v3(0.80, 2.15, -8.25), 0.12, 0.14, 12), 0x8b98a6);
  body.add(cyl(0.22, 0.24, 0.20, 16), 0x5c6672, 0.78, 2.15, -8.25, 0, 0, Math.PI / 2);

  // Horizontal stabilizer winglets on boom + endplates
  const HSTAB = [
    { x: -2.30, y: 0.88, leZ: -6.55, chord: 0.85, halfT: 0.045, twist: 0 },
    { x: -1.00, y: 0.86, leZ: -6.35, chord: 0.98, halfT: 0.06, twist: 0 },
    { x: 0.00, y: 0.85, leZ: -6.25, chord: 1.05, halfT: 0.065, twist: 0 },
    { x: 1.00, y: 0.86, leZ: -6.35, chord: 0.98, halfT: 0.06, twist: 0 },
    { x: 2.30, y: 0.88, leZ: -6.55, chord: 0.85, halfT: 0.045, twist: 0 }
  ];
  const hsH = wingLoft(HSTAB, 16, 24);
  paintVertices(hsH, (x, y) => (y > 0.86 ? 0xcfd8e2 : 0xaebbc8));
  body.addRaw(hsH, null);
  body.add(box(0.04, 0.40, 0.72), 0xaebbc8, 2.28, 1.04, -6.90);
  body.add(box(0.04, 0.40, 0.72), 0xaebbc8, -2.28, 1.04, -6.90);

  // Engine doghouse cowling, vents, exhausts & mast pylon
  const dogGeo = loftSafe([
    ellipseRingZ(0, 1.32, 1.75, 0.42, 0.30, 24),
    ellipseRingZ(0, 1.62, 1.05, 0.78, 0.58, 24),
    ellipseRingZ(0, 1.68, -0.60, 0.84, 0.66, 24),
    ellipseRingZ(0, 1.62, -2.00, 0.72, 0.58, 24),
    ellipseRingZ(0, 1.48, -2.75, 0.45, 0.36, 24)
  ], 34);
  paintVertices(dogGeo, (x, y) => (y > 1.55 ? 0xcfd8e2 : 0xaebbc8));
  body.addRaw(dogGeo, null);
  for (const side of [1, -1]) {
    body.add(box(0.06, 0.28, 0.72), 0x2a313a, side * 0.79, 1.92, 0.72, 0, 0, side * -0.2);
    for (let k = 0; k < 4; k++) {
      body.add(box(0.07, 0.025, 0.70), 0x7d8996, side * 0.80, 1.81 + k * 0.07, 0.72);
    }
    body.add(strutGeo(v3(side * 0.56, 1.90, -2.20), v3(side * 0.80, 2.05, -2.85), 0.21, 0.19, 16), 0x554e46);
    body.add(strutGeo(v3(side * 0.77, 2.03, -2.76), v3(side * 0.815, 2.06, -2.87), 0.15, 0.15, 14), 0x181b20);
  }
  const ringY = (y, rx, rz, m = 24) => {
    const r = [];
    for (let i = 0; i < m; i++) {
      const a = (i / m) * TAU;
      r.push(v3(rx * Math.cos(a), y, 0.5 + rz * Math.sin(a)));
    }
    return r;
  };
  const pylonGeo = loftRings([ringY(2.20, 0.54, 0.62), ringY(2.65, 0.40, 0.46), ringY(3.35, 0.23, 0.28)], 28);
  body.addRaw(pylonGeo, 0xaebbc8);
  body.add(cyl(0.12, 0.15, 0.95, 16), COL.steel, 0, 3.70, 0.5);

  // ---- 2. Cockpit windshield & cabin windows (merged canopyMat) ----
  const canCol = new PartCollector();
  const hWin = [
    [4.45, 5.50, 0.24 * Math.PI, 0.37 * Math.PI],
    [4.45, 5.42, 0.39 * Math.PI, 0.495 * Math.PI],
    [4.45, 5.42, 0.505 * Math.PI, 0.61 * Math.PI],
    [4.45, 5.50, 0.63 * Math.PI, 0.76 * Math.PI],
    [3.45, 4.35, 0.12 * Math.PI, 0.24 * Math.PI],
    [3.45, 4.35, 0.76 * Math.PI, 0.88 * Math.PI],
    [1.72, 2.98, 0.10 * Math.PI, 0.26 * Math.PI],
    [1.72, 2.98, 0.74 * Math.PI, 0.90 * Math.PI]
  ];
  for (const [z0, z1, t0, t1] of hWin) {
    canCol.addRaw(hullPatchGeo(HST, tmpl, z0, z1, t0, t1, 6, 4, 0.026), null);
  }
  const canopyMesh = new THREE.Mesh(canCol.geo(), mats.canopyMat);
  canopyMesh.castShadow = false;
  canopyMesh.receiveShadow = true;
  const canopy = new THREE.Group();
  canopy.add(canopyMesh);
  group.add(canopy);
  parts.canopy = canopy;
  parts.canopyMesh = canopyMesh;

  // Sliding door outlines, handles & rear ramp seam
  for (const side of [1, -1]) {
    if (side === 1) {
      addHullDoorFrame(body, HST, tmpl, 1.25, 3.18, 0.06 * Math.PI, 0.32 * Math.PI, 0x5e6a78);
      addHullDoorFrame(body, HST, tmpl, -3.05, -1.85, -0.24 * Math.PI, 0.03 * Math.PI, 0x5e6a78);
      addThinBoxOnHull(body, HST, tmpl, -1.85, -1.81, -0.24 * Math.PI, 0.03 * Math.PI, 0x5e6a78);
      const hf = hullFrame(HST, tmpl, 1.48, 0.13 * Math.PI, 0.042);
      body.add(box(0.035, 0.045, 0.18), 0x363e48, hf.pos.x, hf.pos.y, hf.pos.z);
    } else {
      addHullDoorFrame(body, HST, tmpl, 1.25, 3.18, 0.68 * Math.PI, 0.94 * Math.PI, 0x5e6a78);
      addHullDoorFrame(body, HST, tmpl, -3.05, -1.85, 0.97 * Math.PI, 1.24 * Math.PI, 0x5e6a78);
      const hf = hullFrame(HST, tmpl, 1.48, 0.87 * Math.PI, 0.042);
      body.add(box(0.035, 0.045, 0.18), 0x363e48, hf.pos.x, hf.pos.y, hf.pos.z);
    }
  }

  // ---- 3. Sponsons, fixed landing gear, FLIR, hoist, cutters & antennas ----
  for (const side of [1, -1]) {
    body.addRaw(loftSafe([
      ellipseRingZ(side * 1.28, -0.56, 2.05, 0.42, 0.26, 20),
      ellipseRingZ(side * 1.28, -0.56, 1.15, 0.66, 0.40, 20),
      ellipseRingZ(side * 1.28, -0.56, -0.85, 0.68, 0.42, 20),
      ellipseRingZ(side * 1.28, -0.56, -2.10, 0.40, 0.26, 20)
    ], 32), 0xaebbc8);
    body.add(box(0.55, 0.22, 1.15), COL.bayDark, side * 1.66, -1.0, 0.15);
  }

  const mainGearZ = 0.15, mainGearX = 2.0;
  const gearMain = new THREE.Group();
  const gmCol = new PartCollector();
  for (const side of [1, -1]) {
    const R = 0.34, yAxle = wheelBottomY + R, x = side * mainGearX;
    addWheel(gmCol, x, yAxle, mainGearZ, R, 0.20);
    gmCol.add(cyl(0.05, 0.05, 0.36, 12), COL.darkSteel, x, yAxle, mainGearZ, 0, 0, Math.PI / 2);
    gmCol.add(strutGeo(v3(side * 1.62, -1.06, mainGearZ), v3(side * 1.80, yAxle + 0.34, mainGearZ), 0.075, 0.085, 12), COL.strutWhite);
    gmCol.add(strutGeo(v3(side * 1.80, yAxle + 0.38, mainGearZ), v3(x, yAxle + 0.03, mainGearZ), 0.046, 0.052, 12), COL.chrome);
    // Trailing arm link & brake line
    gmCol.add(strutGeo(v3(side * 1.78, yAxle + 0.10, mainGearZ - 0.30), v3(x, yAxle, mainGearZ), 0.036, 0.04, 10), COL.darkSteel);
    gmCol.add(box(0.05, 0.22, 0.26), COL.darkSteel, x - side * 0.06, yAxle + 0.18, mainGearZ);
  }
  gearMain.add(gmCol.mesh(mats.bodyMat));
  group.add(gearMain);
  parts.gearMain = gearMain;

  const noseGearZ = 4.10, noseTrunnionY = -0.72;
  const gearNose = buildNoseGearAssembly(mats, {
    wheelBottomY, noseGearZ, trunnionY: noseTrunnionY, axleR: 0.24, halfTrack: 0.20, tireW: 0.13, bodyColor: 0xaebbc8, launchBar: false
  });
  group.add(gearNose);
  parts.gearNose = gearNose;

  // FLIR ball under nose
  body.add(cyl(0.12, 0.15, 0.22, 12), 0x5c6672, 0, -0.76, 5.25);
  body.add(sph(0.24, 18, 14), 0x3a424c, 0, -0.96, 5.25);
  body.add(sph(0.10, 12, 10), 0x101820, 0, -1.00, 5.45);

  // Rescue hoist boom on starboard side (x < 0)
  body.add(strutGeo(v3(-1.08, 0.82, 2.25), v3(-1.26, 1.22, 2.25), 0.06, 0.07, 10), 0x8b98a6);
  body.add(cyl(0.15, 0.15, 0.36, 14), 0x5c6672, -1.24, 1.08, 2.25, 0, 0, Math.PI / 2);
  body.add(strutGeo(v3(-1.26, 1.22, 2.25), v3(-2.25, 1.32, 2.25), 0.048, 0.055, 12), COL.yellow);
  body.add(box(0.10, 0.12, 0.10), 0x3c434c, -2.24, 1.27, 2.25);
  body.add(strutGeo(v3(-2.22, 1.24, 2.25), v3(-2.22, 0.62, 2.25), 0.012, 0.012, 6), 0x262b31);
  body.add(box(0.06, 0.10, 0.05), 0x3c434c, -2.22, 0.58, 2.25);

  // Wire strike cutters, antennas
  body.add(extrudeProfileZY([[ 0.18, 0 ], [ -0.20, 0 ], [ -0.10, 0.34 ]], 0.035, 0.003), 0x5c6672, 0, 1.02, 4.05);
  body.add(extrudeProfileZY([[ 0.14, 0 ], [ -0.16, 0 ], [ -0.06, -0.26 ]], 0.035, 0.003), 0x5c6672, 0, -0.80, 4.42);
  body.add(extrudeProfileZY([[ 0.20, 0 ], [ -0.25, 0 ], [ -0.05, -0.38 ]], 0.035, 0.003), 0x5c6672, 0, 0.10, -5.2);
  body.add(strutGeo(v3(0, 2.40, -8.95), v3(0, 3.05, -9.02), 0.012, 0.008, 6), 0x2a3038);

  // ---- 4. Main rotor Group (hub at (0, 4.15, 0.5)) & blur disc ----
  const hubY = 4.15, hubZ = 0.5;
  const rotor = new THREE.Group();
  rotor.position.set(0, hubY, hubZ);
  const rcol = new PartCollector();
  rcol.add(cyl(0.13, 0.15, 0.35, 16), COL.steel, 0, -0.68, 0);
  rcol.add(cyl(0.44, 0.46, 0.08, 28), 0x4b535e, 0, -0.50, 0);
  rcol.add(cyl(0.38, 0.40, 0.07, 28), 0x8c96a2, 0, -0.42, 0);
  rcol.add(cyl(0.30, 0.34, 0.28, 24), 0x3e4650, 0, 0, 0);
  rcol.add(sph(0.22, 16, 10), 0x9aa4b0, 0, 0.14, 0, 0, 0, 0, 1, 0.55, 1);
  rcol.add(cyl(0.09, 0.09, 0.08, 12), 0x5c6570, 0, 0.24, 0);
  rcol.addRaw(strutGeo(v3(0.30, -0.46, 0), v3(0.20, -0.12, 0), 0.025, 0.025, 8), COL.chrome);

  for (let k = 0; k < 4; k++) {
    const az = (k * Math.PI) / 2;
    const bg = buildMainRotorBlade();
    bg.rotateY(az);
    rcol.addRaw(bg, null);

    const arm = box(0.52, 0.10, 0.17);
    arm.translate(0.44, 0, 0);
    arm.rotateY(az);
    rcol.addRaw(arm, 0x4a535e);

    const cuff = cyl(0.085, 0.085, 0.24, 12);
    cuff.rotateZ(Math.PI / 2);
    cuff.translate(0.62, 0, 0);
    cuff.rotateY(az);
    rcol.addRaw(cuff, 0x6a737e);

    const horn = strutGeo(v3(0.55, -0.02, 0.06), v3(0.48, -0.10, 0.20), 0.022, 0.024, 8);
    horn.rotateY(az);
    rcol.addRaw(horn, COL.steel);
    const link = strutGeo(v3(0.36, -0.42, 0), v3(0.48, -0.10, 0.20), 0.017, 0.017, 8);
    link.rotateY(az);
    rcol.addRaw(link, 0xd0d8e0);
  }
  const rotorMesh = rcol.mesh(mats.bodyMat);
  rotor.add(rotorMesh);
  group.add(rotor);
  parts.rotor = rotor;

  // Per-heli rotor blur disc mesh (never merged)
  const blurMat = new THREE.MeshBasicMaterial({
    color: 0x9aa4ae,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    side: THREE.DoubleSide
  });
  const blurGeo = new THREE.CircleGeometry(7.6, 64);
  blurGeo.rotateX(-Math.PI / 2);
  const rotorBlur = new THREE.Mesh(blurGeo, blurMat);
  rotorBlur.position.set(0, hubY, hubZ);
  rotorBlur.userData.noMerge = true;
  rotorBlur.castShadow = false;
  rotorBlur.receiveShadow = false;
  rotorBlur.visible = false;
  group.add(rotorBlur);
  parts.rotorBlur = rotorBlur;

  // ---- 5. Port-side tail rotor Group (rotates around X) ----
  const tailRotor = new THREE.Group();
  tailRotor.position.set(0.88, 2.15, -8.25);
  const trCol = new PartCollector();
  trCol.add(cyl(0.12, 0.12, 0.22, 16), 0x3c434c, 0, 0, 0, 0, 0, Math.PI / 2);
  trCol.add(cyl(0.07, 0.11, 0.10, 14), 0xb8c2cc, 0.12, 0, 0, 0, 0, Math.PI / 2);
  for (let k = 0; k < 4; k++) {
    const az = (k * Math.PI) / 2;
    const bladeG = box(0.024, 0.62, 0.15);
    bladeG.translate(0, 0.48, 0);
    bladeG.rotateY(0.28);
    bladeG.rotateX(az);
    trCol.addRaw(bladeG, 0x262b31);
    const tipG = box(0.022, 0.11, 0.13);
    tipG.translate(0, 0.815, 0);
    tipG.rotateY(0.28);
    tipG.rotateX(az);
    trCol.addRaw(tipG, COL.yellow);
  }
  tailRotor.add(trCol.mesh(mats.bodyMat));
  group.add(tailRotor);
  parts.tailRotor = tailRotor;

  // ---- 6. Lights, decals, dummy groups & dims ----
  const lightsMesh = buildLightsMesh([
    { x: 1.93, y: -0.48, z: 1.15, r: 0.05, color: COL.red },
    { x: -1.93, y: -0.48, z: 1.15, r: 0.05, color: COL.green },
    { x: 0, y: 1.22, z: -9.15, r: 0.04, color: COL.white },
    { x: 0, y: 2.40, z: -0.60, r: 0.065, color: COL.red },
    { x: 0, y: -1.01, z: -0.80, r: 0.05, color: COL.red }
  ], mats);
  group.add(lightsMesh);

  addHullDecal(decalGroup, decalMat, HST, tmpl, -0.25, -1.45, 0.10 * Math.PI, 0.30 * Math.PI, UV_CODE, 0.042);
  addHullDecal(decalGroup, decalMat, HST, tmpl, -1.45, -0.25, 0.90 * Math.PI, 0.70 * Math.PI, UV_CODE, 0.042);
  addHullDecal(decalGroup, decalMat, BT, btmpl, -3.30, -4.15, 0.12 * Math.PI, 0.34 * Math.PI, UV_STAR, 0.04);
  addHullDecal(decalGroup, decalMat, BT, btmpl, -4.15, -3.30, 0.88 * Math.PI, 0.66 * Math.PI, UV_STAR, 0.04);
  addFlatDecal(decalGroup, decalMat, 0.80, 0.40, UV_FLASH, v3(0.106, 2.50, -8.48), v3(1, 0, 0));
  addFlatDecal(decalGroup, decalMat, 0.80, 0.40, UV_FLASH, v3(-0.106, 2.50, -8.48), v3(-1, 0, 0));

  parts.wingL = dummyGroup(group);
  parts.wingR = dummyGroup(group);
  parts.hook = dummyGroup(group);
  parts.stabGroup = dummyGroup(group);
  parts.afterburner = dummyGroup(group);
  parts.propL = dummyGroup(group);
  parts.propR = dummyGroup(group);
  parts.radome = dummyGroup(group);

  group.add(body.mesh(mats.bodyMat));
  const rotorMaxLocalY = rotorMesh.geometry.boundingBox.max.y;

  const dims = {
    length: 15.40,
    span: 15.20,
    spanFolded: 15.20,
    wheelBottomY,
    noseGearZ,
    mainGearZ,
    mainGearX,
    mainGearRetractLift: 0,
    hookTipLocal: v3(0, wheelBottomY, 0),
    nozzleLeftLocal: null,
    nozzleRightLocal: null,
    tailHeight: (hubY + rotorMaxLocalY) - wheelBottomY,
    bellyClearanceY: -1.30,
    maxFoldAngle: MAX_FOLD
  };
  const rig = {
    isHeli: true,
    trunnionY: noseTrunnionY,
    noseGearZ,
    hookAngleDown: 0,
    hookAngleStow: 0
  };
  return { group, parts, dims, rig };
}

const REQUIRED_PART_KEYS = [
  'wingL', 'wingR', 'gearMain', 'gearNose', 'hook', 'stabGroup', 'afterburner',
  'canopy', 'canopyMesh', 'rotor', 'tailRotor', 'rotorBlur',
  'propL', 'propR', 'radome', 'decalGroup'
];

function ensureMats(mats) {
  const m = mats || {};
  return {
    bodyMat: m.bodyMat || new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.48, metalness: 0.32 }),
    canopyMat: m.canopyMat || new THREE.MeshStandardMaterial({ color: 0x1b3f59, roughness: 0.1, metalness: 0.72, emissive: 0x081a28, emissiveIntensity: 0.35 }),
    afterburnerMat: m.afterburnerMat || new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.88, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
    lightsMat: m.lightsMat || new THREE.MeshBasicMaterial({ vertexColors: true })
  };
}

export function createAircraft(type, mats, opts = {}) {
  if (type !== 'fighter' && type !== 'aew' && type !== 'heli') {
    throw new Error(`Unknown aircraft type "${type}" (expected 'fighter' | 'aew' | 'heli')`);
  }
  const m = ensureMats(mats);
  const defaultCode = type === 'fighter' ? '301' : type === 'aew' ? '701' : '600';
  const code = String(opts && opts.code !== undefined ? opts.code : defaultCode);

  const built = type === 'fighter' ? buildFighter(m, code) : type === 'aew' ? buildAew(m, code) : buildHeli(m, code);
  const { group, parts, dims, rig } = built;

  for (const key of REQUIRED_PART_KEYS) {
    if (!parts[key]) parts[key] = dummyGroup(group);
  }

  const pose = {
    wingFold: 0,
    gear: 1,
    hook: 0,
    pitchCtrl: 0,
    afterburner: 0,
    rotorAngle: 0,
    rotorBlur: 0,
    propAngle: 0,
    radomeAngle: 0
  };

  const ac = {
    type,
    code,
    group,
    parts,
    dims,
    pose,
    setPose(patch) { return setAircraftPose(this, patch); }
  };
  Object.defineProperty(ac, '_rig', { value: rig, enumerable: false, configurable: true });

  // Measure true folded / unfolded lateral span of wing groups for fighter & AEW.
  if (type !== 'heli' && parts.wingL && parts.wingR) {
    const savedPose = { ...pose };
    const spanAtFold = (wf) => {
      setAircraftPose(ac, { wingFold: wf });
      group.updateMatrixWorld(true);
      const b = new THREE.Box3().setFromObject(parts.wingL);
      b.union(new THREE.Box3().setFromObject(parts.wingR));
      return b.isEmpty() ? dims.span : b.max.x - b.min.x;
    };
    dims.span = spanAtFold(0);
    dims.spanFolded = spanAtFold(1);
    Object.assign(pose, savedPose);
  }

  setAircraftPose(ac, {});
  mergeStaticDirectMeshes(group);
  group.updateMatrixWorld(true);
  return ac;
}

export function setAircraftPose(ac, patch = {}) {
  if (!ac) return ac;
  if (!ac.pose) {
    ac.pose = {
      wingFold: 0, gear: 1, hook: 0, pitchCtrl: 0, afterburner: 0,
      rotorAngle: 0, rotorBlur: 0, propAngle: 0, radomeAngle: 0
    };
  }
  if (patch && typeof patch === 'object') Object.assign(ac.pose, patch);

  const p = ac.pose;
  const parts = ac.parts || {};
  const dims = ac.dims || {};
  const rig = ac._rig || {};
  const maxFold = dims.maxFoldAngle || MAX_FOLD;

  const wingFold = clamp(p.wingFold, 0, 1);
  if (parts.wingL) parts.wingL.rotation.z = wingFold * maxFold;
  if (parts.wingR) parts.wingR.rotation.z = -wingFold * maxFold;

  if (rig.isHeli || dims.mainGearRetractLift === 0) {
    if (parts.gearMain) parts.gearMain.position.y = 0;
    if (parts.gearNose) {
      parts.gearNose.rotation.x = 0;
      if (typeof rig.trunnionY === 'number') parts.gearNose.position.y = rig.trunnionY;
    }
  } else {
    const g = clamp(p.gear, 0, 1);
    if (parts.gearMain) parts.gearMain.position.y = (1 - g) * (dims.mainGearRetractLift || 0);
    if (parts.gearNose) {
      parts.gearNose.rotation.x = (1 - g) * 1.50;
      if (typeof rig.trunnionY === 'number') parts.gearNose.position.y = rig.trunnionY;
    }
  }

  if (parts.hook && parts.hook.rotation) {
    const h = clamp(p.hook, 0, 1);
    parts.hook.rotation.x = (rig.hookAngleStow || 0) + ((rig.hookAngleDown || 0) - (rig.hookAngleStow || 0)) * h;
  }

  if (parts.stabGroup) parts.stabGroup.rotation.x = -(p.pitchCtrl || 0) * 0.35;

  if (parts.afterburner) {
    const ab = clamp(p.afterburner, 0, 1.2);
    parts.afterburner.visible = ab > 0.02;
    const wScale = 0.3 + 0.7 * ab;
    const lenScale = 0.2 + 0.8 * ab;
    parts.afterburner.scale.set(wScale, wScale, lenScale);
  }

  if (parts.rotor) parts.rotor.rotation.y = p.rotorAngle || 0;
  if (parts.tailRotor) parts.tailRotor.rotation.x = -(p.rotorAngle || 0) * 4.5;

  if (parts.rotorBlur) {
    const rb = clamp(p.rotorBlur, 0, 1);
    if (parts.rotorBlur.isMesh) {
      parts.rotorBlur.visible = rb > 0.03;
      if (parts.rotorBlur.material) parts.rotorBlur.material.opacity = rb * 0.22;
    } else {
      parts.rotorBlur.visible = false;
    }
  }

  if (parts.propL) parts.propL.rotation.z = p.propAngle || 0;
  if (parts.propR) parts.propR.rotation.z = -(p.propAngle || 0);
  if (parts.radome) parts.radome.rotation.y = p.radomeAngle || 0;

  return ac;
}

export function getHookWorldPoint(ac, out = new THREE.Vector3()) {
  const target = out && out.isVector3 ? out : new THREE.Vector3();
  ac.group.updateWorldMatrix(true, false);
  return ac.group.localToWorld(target.copy(ac.dims.hookTipLocal));
}

export function getNozzleWorldPoints(ac, outArr = [new THREE.Vector3(), new THREE.Vector3()]) {
  if (!ac.dims.nozzleLeftLocal || !ac.dims.nozzleRightLocal) return [];
  let arr = Array.isArray(outArr) ? outArr : null;
  if (!arr || arr.length < 2) arr = [new THREE.Vector3(), new THREE.Vector3()];
  if (!arr[0] || !arr[0].isVector3) arr[0] = new THREE.Vector3();
  if (!arr[1] || !arr[1].isVector3) arr[1] = new THREE.Vector3();
  ac.group.updateWorldMatrix(true, false);
  ac.group.localToWorld(arr[0].copy(ac.dims.nozzleLeftLocal));
  ac.group.localToWorld(arr[1].copy(ac.dims.nozzleRightLocal));
  return arr;
}
