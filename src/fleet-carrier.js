import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  applyCreasedNormals,
  loftRings,
  chamferBox,
  mergeColored,
  makeDecalPlane,
  orientPlaneOutward
} from './geometry-utils.js';

// ---------------------------------------------------------------------------
// Fixed layout constants (must stay in sync with air-ops.js)
// ---------------------------------------------------------------------------
export const DECK_Y = 19.6;
const DECK_BOTTOM = 18.8;
const HULL_LEN = 332;
const DECK_BEAM = 74;

export const LANDING = Object.freeze({
  angleDeg: 9,
  ox: -1.0,
  oz: -110.0,
  sStart: -53,
  sEnd: 103,
  sTd: -22,
  wireS: Object.freeze([-40, -28, -16, -4])
});

export const CATAPULTS = Object.freeze([
  Object.freeze({ x0: -13, z0: 80, dx: 0, dz: 1, stroke: 78 }),
  Object.freeze({ x0: 4.5, z0: 80, dx: 0, dz: 1, stroke: 78 })
]);

// Flight deck outline in ship (x, z), ordered around perimeter.
// +X port, -X starboard, +Z bow, -Z stern.
export const DECK_OUTLINE = [
  [-30, -166],
  [-34, -158],
  [-37.5, -138],
  [-38, -120],
  [-38, -112],
  [-38, 50],
  [-38, 62],
  [-37, 104],
  [-32, 138],
  [-22, 158],
  [-12, 166],
  [10, 166],
  [22, 156],
  [31, 134],
  [35, 110],
  [36, 96],
  [36, 20],
  [36, -12],
  [35.5, -60],
  [35.5, -106],
  [27, -134],
  [24, -158],
  [24, -166]
];

const LANDING_RAD = (LANDING.angleDeg * Math.PI) / 180;
const LAND_SIN = Math.sin(LANDING_RAD);
const LAND_COS = Math.cos(LANDING_RAD);

function landingPoint(s, perpOffset = 0) {
  // Direction (sin a, 0, cos a); perpendicular (cos a, 0, -sin a)
  return [
    LANDING.ox + LAND_SIN * s + LAND_COS * perpOffset,
    LANDING.oz + LAND_COS * s - LAND_SIN * perpOffset
  ];
}

export function pointInDeckOutline(x, z, outline = DECK_OUTLINE) {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const xi = outline[i][0], zi = outline[i][1];
    const xj = outline[j][0], zj = outline[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

// Cleans a geometry into non-indexed, finite positions, unit normals, uv (and color).
// Drops degenerate triangles. Applies transform matrix and optional uniform color.
// Never mutates or disposes caller geometry.
function cleanPartGeometry(geo, color, mat) {
  let src = geo.index ? geo.toNonIndexed() : geo;
  if (!src.attributes.normal) src.computeVertexNormals();
  const pos = src.attributes.position;
  const nor = src.attributes.normal;
  const uv = src.attributes.uv;
  const col = src.attributes.color;

  const normalMat = new THREE.Matrix3().getNormalMatrix(mat);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  const flipWinding = mat.determinant() < 0;
  const maxVerts = pos.count;
  const outPos = new Float32Array(maxVerts * 3);
  const outNor = new Float32Array(maxVerts * 3);
  const outUv = new Float32Array(maxVerts * 2);
  const outCol = color !== undefined && color !== null ? new Float32Array(maxVerts * 3) : (col ? new Float32Array(maxVerts * 3) : new Float32Array(maxVerts * 3));
  const cObj = color !== undefined && color !== null
    ? (color.isColor ? color : new THREE.Color(color))
    : null;

  let keptVerts = 0;
  for (let t = 0; t < maxVerts / 3; t++) {
    const i0 = t * 3, i1 = i0 + 1, i2 = i0 + 2;
    const ax0 = pos.getX(i0), ay0 = pos.getY(i0), az0 = pos.getZ(i0);
    v.set(ax0, ay0, az0).applyMatrix4(mat);
    const ax = v.x, ay = v.y, az = v.z;
    v.set(pos.getX(i1), pos.getY(i1), pos.getZ(i1)).applyMatrix4(mat);
    const bx = v.x, by = v.y, bz = v.z;
    v.set(pos.getX(i2), pos.getY(i2), pos.getZ(i2)).applyMatrix4(mat);
    const cx = v.x, cy = v.y, cz = v.z;

    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let fnx = uy * vz - uz * vy;
    let fny = uz * vx - ux * vz;
    let fnz = ux * vy - uy * vx;
    const areaSq = fnx * fnx + fny * fny + fnz * fnz;
    if (!(areaSq > 1e-10) || !Number.isFinite(ax + ay + az + bx + by + bz + cx + cy + cz)) continue;
    const invLen = 1 / Math.sqrt(areaSq);
    fnx *= invLen; fny *= invLen; fnz *= invLen;

    const idx = flipWinding ? [i0, i2, i1] : [i0, i1, i2];
    for (let k = 0; k < 3; k++) {
      const vi = idx[k];
      const base = keptVerts + k;
      outPos[base * 3] = k === 0 ? ax : k === 1 ? bx : cx;
      outPos[base * 3 + 1] = k === 0 ? ay : k === 1 ? by : cy;
      outPos[base * 3 + 2] = k === 0 ? az : k === 1 ? bz : cz;

      if (nor) {
        n.set(nor.getX(vi), nor.getY(vi), nor.getZ(vi)).applyMatrix3(normalMat);
        const nl = n.length();
        if (Number.isFinite(nl) && nl > 0.5) {
          n.multiplyScalar(1 / nl);
          outNor[base * 3] = n.x; outNor[base * 3 + 1] = n.y; outNor[base * 3 + 2] = n.z;
        } else {
          outNor[base * 3] = fnx; outNor[base * 3 + 1] = fny; outNor[base * 3 + 2] = fnz;
        }
      } else {
        outNor[base * 3] = fnx; outNor[base * 3 + 1] = fny; outNor[base * 3 + 2] = fnz;
      }

      outUv[base * 2] = uv ? uv.getX(vi) : 0;
      outUv[base * 2 + 1] = uv ? uv.getY(vi) : 0;

      if (cObj) {
        outCol[base * 3] = cObj.r; outCol[base * 3 + 1] = cObj.g; outCol[base * 3 + 2] = cObj.b;
      } else if (col) {
        outCol[base * 3] = col.getX(vi); outCol[base * 3 + 1] = col.getY(vi); outCol[base * 3 + 2] = col.getZ(vi);
      } else {
        outCol[base * 3] = 1; outCol[base * 3 + 1] = 1; outCol[base * 3 + 2] = 1;
      }
    }
    keptVerts += 3;
  }
  if (src !== geo) src.dispose();

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(outPos.slice(0, keptVerts * 3), 3));
  out.setAttribute('normal', new THREE.BufferAttribute(outNor.slice(0, keptVerts * 3), 3));
  out.setAttribute('uv', new THREE.BufferAttribute(outUv.slice(0, keptVerts * 2), 2));
  out.setAttribute('color', new THREE.BufferAttribute(outCol.slice(0, keptVerts * 3), 3));
  return out;
}

// Same contract as mergeColored but preserves per-vertex colors when p.color is omitted
// and never disposes caller-supplied geometries.
function mergeParts(parts) {
  const geos = parts.map((p) => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(p.rx || 0, p.ry || 0, p.rz || 0, 'XYZ'));
    const mat = new THREE.Matrix4().compose(
      new THREE.Vector3(p.x || 0, p.y || 0, p.z || 0),
      q,
      new THREE.Vector3(p.sx ?? 1, p.sy ?? 1, p.sz ?? 1)
    );
    return cleanPartGeometry(p.geo, p.color, mat);
  });
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

function computePartsBox3(parts) {
  const box = new THREE.Box3();
  const m = new THREE.Matrix4();
  const tmp = new THREE.Box3();
  for (const p of parts) {
    p.geo.computeBoundingBox();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(p.rx || 0, p.ry || 0, p.rz || 0, 'XYZ'));
    m.compose(
      new THREE.Vector3(p.x || 0, p.y || 0, p.z || 0),
      q,
      new THREE.Vector3(p.sx ?? 1, p.sy ?? 1, p.sz ?? 1)
    );
    tmp.copy(p.geo.boundingBox).applyMatrix4(m);
    box.union(tmp);
  }
  return box;
}

// Horizontal trapezoid / polygon slab with thickness `thick` (in Y), outline [[x, z], ...]
function slabXZ(pointsXZ, thick) {
  const shape = new THREE.Shape(pointsXZ.map(([x, z]) => new THREE.Vector2(x, -z)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false, steps: 1 });
  g.rotateX(-Math.PI / 2);
  return g;
}

// Vertical polygon fin in (z, y) extruded by width along X
function finZY(pointsZY, width) {
  const shape = new THREE.Shape(pointsZY.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false, steps: 1 });
  g.translate(0, 0, -width / 2);
  g.rotateY(-Math.PI / 2);
  return applyCreasedNormals(g, 0.5);
}

// ---------------------------------------------------------------------------
// Hull loft
// ---------------------------------------------------------------------------
const HULL_STATIONS = [
  [-164, 15.0, 21.5, -6.5],
  [-158, 16.0, 23.5, -8.0],
  [-146, 17.0, 25.5, -9.5],
  [-130, 18.0, 26.5, -10.2],
  [-110, 18.5, 27.2, -10.5],
  [-85, 18.8, 27.5, -10.6],
  [-55, 19.0, 27.6, -10.6],
  [-20, 19.0, 27.6, -10.6],
  [15, 19.0, 27.4, -10.6],
  [45, 18.6, 26.8, -10.4],
  [75, 17.6, 25.8, -10.0],
  [100, 15.8, 24.0, -9.2],
  [120, 13.0, 21.0, -8.4],
  [138, 9.5, 17.2, -7.4],
  [152, 5.8, 11.5, -6.4],
  [161, 2.6, 6.0, -5.6],
  [166, 0.45, 0.8, -5.2]
];

function sampleHullStation(z) {
  if (z <= HULL_STATIONS[0][0]) {
    const s = HULL_STATIONS[0];
    return { bWl: s[1], bTop: s[2], keelY: s[3] };
  }
  const last = HULL_STATIONS[HULL_STATIONS.length - 1];
  if (z >= last[0]) return { bWl: last[1], bTop: last[2], keelY: last[3] };
  for (let i = 0; i < HULL_STATIONS.length - 1; i++) {
    const a = HULL_STATIONS[i], b = HULL_STATIONS[i + 1];
    if (z >= a[0] && z <= b[0]) {
      const t = (z - a[0]) / (b[0] - a[0]);
      const sm = t * t * (3 - 2 * t) * 0.35 + t * 0.65; // mostly linear, gentle rounding
      return {
        bWl: a[1] + (b[1] - a[1]) * sm,
        bTop: a[2] + (b[2] - a[2]) * sm,
        keelY: a[3] + (b[3] - a[3]) * sm
      };
    }
  }
  return { bWl: last[1], bTop: last[2], keelY: last[3] };
}

const HULL_SIDE_Y = (keelY) => {
  const span = -0.55 - keelY;
  return [
    keelY + 0.28 * span,
    keelY + 0.55 * span,
    keelY + 0.8 * span,
    -0.55,
    0.0,
    1.15,
    4.5,
    8.5,
    13.0,
    16.8,
    18.8
  ];
};

function halfBeamAtY(y, st) {
  if (y <= 0) {
    const t = Math.max(0, Math.min(1, (y - st.keelY) / (0 - st.keelY)));
    return st.bWl * (0.42 + 0.58 * Math.pow(t, 0.45));
  }
  const t = Math.min(1, y / DECK_BOTTOM);
  return st.bWl + (st.bTop - st.bWl) * Math.pow(t, 0.85);
}

export function hullHalfBeamAt(z, y) {
  const st = sampleHullStation(z);
  return halfBeamAtY(Math.max(st.keelY + 0.01, Math.min(DECK_BOTTOM, y)), st);
}

function buildHullGeometry() {
  const zs = [];
  const nZ = 52;
  for (let i = 0; i < nZ; i++) {
    const t = i / (nZ - 1);
    // denser near stern & bow
    const s = t + 0.06 * Math.sin(2 * Math.PI * (t - 0.5));
    zs.push(-164 + (166 - -164) * Math.max(0, Math.min(1, s)));
  }
  zs[0] = -164;
  zs[zs.length - 1] = 166;
  zs.sort((a, b) => a - b);

  const rings = zs.map((z) => {
    const st = sampleHullStation(z);
    const levels = HULL_SIDE_Y(st.keelY);
    const ring = [new THREE.Vector3(0, st.keelY, z)];
    for (const y of levels) ring.push(new THREE.Vector3(-halfBeamAtY(y, st), y, z));
    ring.push(new THREE.Vector3(0, DECK_BOTTOM, z));
    for (let i = levels.length - 1; i >= 0; i--) {
      const y = levels[i];
      ring.push(new THREE.Vector3(halfBeamAtY(y, st), y, z));
    }
    return ring;
  });

  const m = rings[0].length;
  const lofted = loftRings(rings, 28);
  // loftRings appends bottom/top horizontal-ref cap fans at the end; replace with Z-normal caps
  const capVertCount = 2 * (m - 2) * 3;
  const totalVerts = lofted.attributes.position.count;
  const sideVerts = totalVerts - capVertCount;
  const posArr = Array.from(lofted.attributes.position.array.subarray(0, sideVerts * 3));
  const norArr = Array.from(lofted.attributes.normal.array.subarray(0, sideVerts * 3));
  lofted.dispose();

  const pushCapTri = (a, b, c, zRef, nx, ny, nz) => {
    // orient triangle so geometric normal aligns with (0,0,nz)
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const crossZ = ux * vy - uy * vx;
    const flip = (nz < 0 && crossZ > 0) || (nz > 0 && crossZ < 0);
    const order = flip ? [a, c, b] : [a, b, c];
    for (const p of order) {
      posArr.push(p.x, p.y, zRef);
      norArr.push(nx, ny, nz);
    }
  };

  // Stern transom cap at z = -164 (normal -Z)
  const bot = rings[0];
  for (let i = 1; i < m - 1; i++) pushCapTri(bot[0], bot[i], bot[i + 1], -164, 0, 0, -1);
  // Bow stem cap at z = +166 (normal +Z)
  const top = rings[rings.length - 1];
  for (let i = 1; i < m - 1; i++) pushCapTri(top[0], top[i], top[i + 1], 166, 0, 0, 1);

  const count = posArr.length / 3;
  const colors = new Float32Array(count * 3);
  const cRed = new THREE.Color(0x8a2622);
  const cBlack = new THREE.Color(0x1a1d21);
  const cGray = new THREE.Color(0x8f99a4);
  const cGrayTop = new THREE.Color(0x98a2ac);
  for (let t = 0; t < count / 3; t++) {
    const i = t * 9;
    const cy = (posArr[i + 1] + posArr[i + 4] + posArr[i + 7]) / 3;
    const c = cy < -0.55 ? cRed : cy < 1.15 ? cBlack : cy > 17.2 ? cGrayTop : cGray;
    for (let k = 0; k < 3; k++) {
      colors[(t * 3 + k) * 3] = c.r;
      colors[(t * 3 + k) * 3 + 1] = c.g;
      colors[(t * 3 + k) * 3 + 2] = c.b;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norArr, 3));
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

// ---------------------------------------------------------------------------
// Flight deck geometry + texture
// ---------------------------------------------------------------------------
const UV_XMIN = -40, UV_XMAX = 40, UV_ZMIN = -167, UV_ZMAX = 167;

// 4 deck-edge aircraft elevator outlines (shared by texture & parking checks)
export const ELEVATORS = [
  { x: -33.5, z: 38, w: 7.0, l: 18 },
  { x: -34.6, z: -76, w: 5.2, l: 18 },
  { x: 32.9, z: 52, w: 5.0, l: 18 },
  { x: 31.5, z: -98, w: 5.8, l: 18 }
];

function buildDeckGeometries() {
  const shapePts = DECK_OUTLINE.map(([x, z]) => new THREE.Vector2(x, -z));
  const shape = new THREE.Shape(shapePts);
  const slab = new THREE.ExtrudeGeometry(shape, { depth: 0.8, bevelEnabled: false, steps: 1 });
  slab.rotateX(-Math.PI / 2);
  slab.translate(0, DECK_BOTTOM - 0.02, 0); // slab y in [18.78, 19.58]

  const under = new THREE.ShapeGeometry(shape);
  under.rotateX(Math.PI / 2); // normal -Y
  under.translate(0, DECK_BOTTOM - 0.03, 0);

  const topGeo = new THREE.ShapeGeometry(shape);
  topGeo.rotateX(-Math.PI / 2); // normal +Y, maps (sx, sy) -> (x, 0, -sy) = (x, 0, z)
  topGeo.translate(0, DECK_Y, 0);

  // Explicit UVs from ship (x, z) so canvas mapping is exact
  const pos = topGeo.attributes.position;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    uv[i * 2] = (x - UV_XMIN) / (UV_XMAX - UV_XMIN);
    uv[i * 2 + 1] = 1 - (z - UV_ZMIN) / (UV_ZMAX - UV_ZMIN);
  }
  topGeo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return { slab, under, topGeo };
}

function offsetPolygonInward(poly, dist) {
  // Compute signed area to know winding
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const sign = area >= 0 ? 1 : -1; // CCW in (x,z) => interior left of directed edge
  const lines = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    // Robust inward normal: pick direction that moves midpoint inside polygon
    let inx = (-dz / len) * sign;
    let inz = (dx / len) * sign;
    const mx = (a[0] + b[0]) * 0.5, mz = (a[1] + b[1]) * 0.5;
    if (!pointInDeckOutline(mx + inx, mz + inz, poly)) { inx = -inx; inz = -inz; }
    lines.push({ x: a[0] + inx * dist, z: a[1] + inz * dist, dx: dx / len, dz: dz / len });
  }
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const L0 = lines[(i + lines.length - 1) % lines.length];
    const L1 = lines[i];
    // intersect L0 + t*(dx0,dz0) = L1 + s*(dx1,dz1)
    const det = L0.dx * (-L1.dz) - L0.dz * (-L1.dx);
    if (Math.abs(det) < 1e-6) {
      out.push([L1.x, L1.z]);
    } else {
      const rx = L1.x - L0.x, rz = L1.z - L0.z;
      const t = (rx * (-L1.dz) - rz * (-L1.dx)) / det;
      const px = L0.x + L0.dx * t, pz = L0.z + L0.dz * t;
      const mx = (L0.x + L1.x) * 0.5, mz = (L0.z + L1.z) * 0.5;
      if (Math.hypot(px - mx, pz - mz) > dist * 4) out.push([L1.x, L1.z]);
      else out.push([px, pz]);
    }
  }
  return out;
}

function buildDeckTexture(hullNumber) {
  const W = 2048, H = 2048;
  const toPx = (x, z) => [
    ((x - UV_XMIN) / (UV_XMAX - UV_XMIN)) * W,
    ((z - UV_ZMIN) / (UV_ZMAX - UV_ZMIN)) * H
  ];

  let canvas = null;
  let ctx = null;
  if (typeof document !== 'undefined') {
    canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    ctx = canvas.getContext('2d');
  }

  let tex;
  if (ctx) {
    // Base non-skid asphalt
    ctx.fillStyle = '#363c44';
    ctx.fillRect(0, 0, W, H);

    // Subtle noise speckle
    let seed = 1234567;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 26000; i++) {
      const px = rnd() * W, py = rnd() * H;
      ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.06)';
      ctx.fillRect(px, py, 1 + rnd() * 2, 1 + rnd() * 2);
    }

    // Polygon helpers in ship meters
    const fillPolyM = (pts, fill) => {
      ctx.beginPath();
      pts.forEach(([x, z], i) => {
        const [px, py] = toPx(x, z);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = fill;
      ctx.fill();
    };
    const strokeSegM = (x1, z1, x2, z2, widthM, color) => {
      const [p1x, p1y] = toPx(x1, z1);
      const [p2x, p2y] = toPx(x2, z2);
      const lenPx = Math.hypot(p2x - p1x, p2y - p1y);
      if (lenPx < 0.5) return;
      // perpendicular in pixel space scaled to approximate meters
      const dx = p2x - p1x, dy = p2y - p1y;
      const nx = -dy / lenPx, ny = dx / lenPx;
      const hwPx = (widthM * 0.5) * Math.min(W / (UV_XMAX - UV_XMIN), H / (UV_ZMAX - UV_ZMIN));
      ctx.beginPath();
      ctx.moveTo(p1x + nx * hwPx, p1y + ny * hwPx);
      ctx.lineTo(p2x + nx * hwPx, p2y + ny * hwPx);
      ctx.lineTo(p2x - nx * hwPx, p2y - ny * hwPx);
      ctx.lineTo(p1x - nx * hwPx, p1y - ny * hwPx);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    };
    const dashedSegM = (x1, z1, x2, z2, widthM, dashM, gapM, color) => {
      const dx = x2 - x1, dz = z2 - z1;
      const len = Math.hypot(dx, dz);
      if (len < 1e-4) return;
      const ux = dx / len, uz = dz / len;
      for (let s = 0; s < len; s += dashM + gapM) {
        const e = Math.min(len, s + dashM);
        strokeSegM(x1 + ux * s, z1 + uz * s, x1 + ux * e, z1 + uz * e, widthM, color);
      }
    };
    const bandAlongLanding = (s0, s1, o0, o1, color) => {
      fillPolyM([
        landingPoint(s0, o0),
        landingPoint(s1, o0),
        landingPoint(s1, o1),
        landingPoint(s0, o1)
      ], color);
    };

    // Clip all deck paint to exact deck outline
    ctx.save();
    ctx.beginPath();
    DECK_OUTLINE.forEach(([x, z], i) => {
      const [px, py] = toPx(x, z);
      if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.clip();

    // Landing strip darker non-skid band
    bandAlongLanding(LANDING.sStart - 10, LANDING.sEnd + 6, -14.2, 14.2, '#2b3138');

    // Tire skid marks near touchdown zone
    for (let i = 0; i < 22; i++) {
      const off = (rnd() - 0.5) * 15;
      const s0 = -42 + rnd() * 30;
      const len = 14 + rnd() * 26;
      bandAlongLanding(s0, s0 + len, off - 0.45, off + 0.45, 'rgba(15,18,22,0.22)');
    }

    // Foul lines (starboard boundary yellow/red, port boundary yellow dashed)
    bandAlongLanding(LANDING.sStart, LANDING.sEnd + 4, -15.1, -14.4, '#d8b032');
    for (let s = LANDING.sStart; s < LANDING.sEnd; s += 12) {
      bandAlongLanding(s, s + 6, -15.6, -15.2, '#c43c32');
    }
    for (let s = LANDING.sStart; s < LANDING.sEnd; s += 11) {
      bandAlongLanding(s, s + 5.5, 14.4, 15.0, '#d8b032');
    }

    // White landing centerline dashes
    for (let s = LANDING.sStart + 2; s < LANDING.sEnd; s += 16) {
      bandAlongLanding(s, s + 9, -0.32, 0.32, '#eef2f6');
    }

    // Threshold bars ("piano keys") near s = -48, parallel to centerline
    const keyOffsets = [-12.2, -8.7, -5.2, -1.7, 1.7, 5.2, 8.7, 12.2];
    for (const o of keyOffsets) {
      bandAlongLanding(-50.5, -43.5, o - 0.62, o + 0.62, '#eef2f6');
    }
    // Threshold cross bar at stern end of strip
    bandAlongLanding(-52.6, -51.8, -13.5, 13.5, '#eef2f6');

    // 4 arresting wire stripes (white painted bars + steel wire shadow)
    for (const ws of LANDING.wireS) {
      bandAlongLanding(ws - 0.45, ws + 0.45, -13.6, 13.6, '#eef2f6');
      bandAlongLanding(ws + 0.55, ws + 0.95, -13.4, 13.4, 'rgba(18,22,26,0.65)');
    }

    // Catapult tracks (2 bow) from z=77 to z=161
    for (const cat of CATAPULTS) {
      const cx = cat.x0;
      // dark track bed
      ctx.fillStyle = '#1f252b';
      const [r0x, r0y] = toPx(cx - 1.25, 77);
      const [r1x, r1y] = toPx(cx + 1.25, 161);
      ctx.fillRect(Math.min(r0x, r1x), Math.min(r0y, r1y), Math.abs(r1x - r0x), Math.abs(r1y - r0y));
      // twin slots & center steel rail
      strokeSegM(cx - 0.72, 77, cx - 0.72, 161, 0.28, '#0d1014');
      strokeSegM(cx + 0.72, 77, cx + 0.72, 161, 0.28, '#0d1014');
      strokeSegM(cx, 77, cx, 161, 0.42, '#8c98a4');
      // white flanking dashed lines
      dashedSegM(cx - 4.3, 68, cx - 4.3, 158, 0.32, 5, 4, '#e6ecf2');
      dashedSegM(cx + 4.3, 68, cx + 4.3, 158, 0.32, 5, 4, '#e6ecf2');
      // yellow JBD outline rectangle behind hinge (z 59.5..65.8)
      const x0 = cx - 6.3, x1 = cx + 6.3, z0 = 59.5, z1 = 65.8;
      strokeSegM(x0, z0, x1, z0, 0.36, '#e8c33a');
      strokeSegM(x0, z1, x1, z1, 0.36, '#e8c33a');
      strokeSegM(x0, z0, x0, z1, 0.36, '#e8c33a');
      strokeSegM(x1, z0, x1, z1, 0.36, '#e8c33a');
      // white launch track start bar
      strokeSegM(cx - 5.5, cat.z0, cx + 5.5, cat.z0, 0.5, '#eef2f6');
    }

    // Waist catapult optional track along angled deck starboard side (visual only)
    for (let s = -20; s < 75; s += 9) {
      bandAlongLanding(s, s + 5, -23.8, -23.2, 'rgba(230,236,242,0.55)');
    }

    // 4 aircraft elevator yellow dashed outlines
    for (const e of ELEVATORS) {
      const x0 = e.x - e.w / 2, x1 = e.x + e.w / 2;
      const z0 = e.z - e.l / 2, z1 = e.z + e.l / 2;
      dashedSegM(x0, z0, x1, z0, 0.45, 2.2, 1.4, '#e8c33a');
      dashedSegM(x1, z0, x1, z1, 0.45, 2.2, 1.4, '#e8c33a');
      dashedSegM(x1, z1, x0, z1, 0.45, 2.2, 1.4, '#e8c33a');
      dashedSegM(x0, z1, x0, z0, 0.45, 2.2, 1.4, '#e8c33a');
    }

    // Perimeter white dashed safety line inset ~2m from edge
    const insetPoly = offsetPolygonInward(DECK_OUTLINE, 2.0);
    for (let i = 0; i < insetPoly.length; i++) {
      const a = insetPoly[i], b = insetPoly[(i + 1) % insetPoly.length];
      dashedSegM(a[0], a[1], b[0], b[1], 0.35, 5.5, 4.0, '#e8eef4');
    }

    // Large white hull number on bow + smaller near stern (skew-free transform)
    const drawShipText = (text, cx, cz, dirX, dirZ, upX, upZ, sizeM) => {
      const [px, py] = toPx(cx, cz);
      const sx = W / (UV_XMAX - UV_XMIN);
      const sy = H / (UV_ZMAX - UV_ZMIN);
      ctx.save();
      ctx.transform(sx * dirX, sy * dirZ, -sx * upX, -sy * upZ, px, py);
      ctx.font = `bold ${sizeM}px "Arial Black", Impact, Arial, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(20,24,30,0.45)';
      ctx.fillText(text, 0.35, 0.35);
      ctx.fillStyle = '#f2f5f8';
      ctx.fillText(text, 0, 0);
      ctx.restore();
    };
    // Bow number: upright when viewed from stern facing bow (+Z): reading dir -X, up +Z
    drawShipText(String(hullNumber), -4.5, 136, -1, 0, 0, 1, 17.5);
    // Smaller stern quarter number on port side clear of landing strip
    drawShipText(String(hullNumber), 15.5, -154, -1, 0, 0, 1, 8.5);

    ctx.restore();

    tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return tex;
  }

  // Node / headless fallback: deterministic DataTexture
  const NW = 512, NH = 512;
  const data = new Uint8Array(NW * NH * 4);
  for (let i = 0; i < NW * NH; i++) {
    const shade = 54 + (i % 7) - 3;
    data[i * 4] = shade;
    data[i * 4 + 1] = shade + 6;
    data[i * 4 + 2] = shade + 14;
    data[i * 4 + 3] = 255;
  }
  tex = new THREE.DataTexture(data, NW, NH, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Parked folded-wing fighter prototype (local +Z nose, wheels bottom at y=0)
// ---------------------------------------------------------------------------
function buildFighterPrototypeGeometry() {
  const parts = [];
  const add = (geo, color, opts = {}) => parts.push({ geo, color, ...opts });

  // Fuselage lathe along Y -> rotateX(PI/2) maps +Y to +Z (nose)
  const profile = [
    [0.52, -6.3], [0.78, -5.9], [0.88, -4.8], [0.95, -3.0], [1.0, -1.2],
    [0.98, 0.8], [0.9, 2.2], [0.78, 3.4], [0.62, 4.5], [0.44, 5.5], [0.24, 6.2], [0.04, 6.45]
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const fusGeo = new THREE.LatheGeometry(profile, 20);
  fusGeo.scale(1.28, 1, 0.86); // widen fuselage in X, flatten in Z before rotating
  fusGeo.rotateX(Math.PI / 2); // nose (+Y lathe axis) now points along +Z
  add(fusGeo, 0x9aa5b1, { y: 1.72 });

  // Nose radome
  const nose = new THREE.CylinderGeometry(0.04, 0.31, 1.3, 16, 1, false);
  nose.rotateX(Math.PI / 2);
  add(nose, 0x6e7882, { y: 1.72, z: 6.5 });
  // Pitot
  const pitot = new THREE.CylinderGeometry(0.018, 0.03, 1.2, 8);
  pitot.rotateX(Math.PI / 2);
  add(pitot, 0x3c4249, { y: 1.72, z: 7.6 });

  // Canopy
  add(new THREE.SphereGeometry(1, 20, 14), 0x182836, { x: 0, y: 2.32, z: 2.2, sx: 0.6, sy: 0.52, sz: 2.15 });
  add(new THREE.BoxGeometry(1.25, 0.18, 4.0), 0x87929e, { x: 0, y: 2.0, z: 2.2 });

  // Inner wings (swept trapezoids)
  const innerWingR = [[0.9, 1.0], [3.65, -0.9], [3.65, -2.3], [0.9, -2.9]];
  const innerWingL = innerWingR.map(([x, z]) => [-x, z]).reverse();
  const iwR = slabXZ(innerWingR, 0.14);
  add(iwR, 0x9aa5b1, { y: 1.42 });
  const iwL = slabXZ(innerWingL, 0.14);
  add(iwL, 0x9aa5b1, { y: 1.42 });

  // Folded outer wings (folded steeply upward ~30 deg from vertical)
  for (const side of [-1, 1]) {
    const panel = new THREE.BoxGeometry(1.85, 0.13, 1.5);
    panel.translate(0.92, 0, 0); // extends outward in +X from hinge
    add(panel, 0x8f9aa6, {
      x: side * 3.6, y: 1.5, z: -1.5,
      rz: side * (Math.PI / 2 - 0.5),
      sx: side
    });
  }

  // Horizontal stabilators
  for (const side of [-1, 1]) {
    const st = slabXZ([[0, 0], [1.9, -0.9], [1.9, -1.8], [0, -1.5]], 0.1);
    add(st, 0x939ea9, { x: side * 0.85, y: 1.6, z: -4.6, sx: side, rz: side * 0.1 });
  }

  // Twin canted vertical tails (in ZY plane)
  const tailPts = [[-3.4, 0], [-5.6, 0], [-6.2, 2.25], [-5.0, 2.25]];
  for (const side of [-1, 1]) {
    add(finZY(tailPts, 0.12), 0x98a3af, { x: side * 0.88, y: 2.2, rz: -side * 0.26 });
  }

  // Intakes + dark intake mouths
  for (const side of [-1, 1]) {
    add(new THREE.BoxGeometry(0.78, 0.85, 2.7), 0x949fa9, { x: side * 1.12, y: 1.32, z: 0.35, ry: side * 0.06 });
    add(new THREE.BoxGeometry(0.66, 0.72, 0.08), 0x14181d, { x: side * 1.2, y: 1.32, z: 1.72 });
  }

  // Underwing drop tanks (lathe) -> adds scale & authentic parked look
  const tankProf = [[0.03, -2.2], [0.24, -1.7], [0.32, -0.6], [0.32, 0.8], [0.22, 1.8], [0.03, 2.25]].map(([r, y]) => new THREE.Vector2(r, y));
  const tankGeo = new THREE.LatheGeometry(tankProf, 12);
  tankGeo.rotateX(Math.PI / 2);
  for (const side of [-1, 1]) {
    add(tankGeo.clone(), 0x8b96a2, { x: side * 2.15, y: 1.08, z: -0.7 });
    add(new THREE.BoxGeometry(0.1, 0.3, 1.2), 0x6e7882, { x: side * 2.15, y: 1.38, z: -0.7 });
  }
  tankGeo.dispose();

  // Twin exhaust nozzles
  const noz = new THREE.CylinderGeometry(0.44, 0.56, 0.9, 16);
  noz.rotateX(Math.PI / 2);
  add(noz.clone(), 0x3a3f46, { x: -0.58, y: 1.7, z: -6.35 });
  add(noz.clone(), 0x3a3f46, { x: 0.58, y: 1.7, z: -6.35 });
  noz.dispose();

  // Landing gear (wheels touch y = 0 exactly)
  const mkWheel = (x, y, z, r, w) => {
    const g = new THREE.CylinderGeometry(r, r, w, 14);
    g.rotateZ(Math.PI / 2);
    add(g, 0x1b1d20, { x, y, z });
  };
  const strutGeo = new THREE.CylinderGeometry(0.065, 0.075, 1.0, 8);
  add(strutGeo.clone(), 0xc8cfd6, { x: 0, y: 0.75, z: 3.8 });
  mkWheel(0, 0.24, 3.8, 0.24, 0.18); // bottom at y = 0
  for (const side of [-1, 1]) {
    add(strutGeo.clone(), 0xc8cfd6, { x: side * 1.0, y: 0.85, z: -1.4 });
    mkWheel(side * 1.0, 0.32, -1.4, 0.32, 0.24); // bottom at y = 0
    add(new THREE.BoxGeometry(0.06, 0.55, 0.7), 0x9aa5b1, { x: side * 1.28, y: 0.95, z: -1.4 });
  }
  strutGeo.dispose();
  // Arresting hook
  add(new THREE.BoxGeometry(0.08, 0.08, 1.8), 0x33383e, { x: 0, y: 1.15, z: -6.2, rx: 0.18 });

  const proto = mergeParts(parts);
  for (const p of parts) p.geo.dispose();
  return proto;
}

// ---------------------------------------------------------------------------
// Main builder
// ---------------------------------------------------------------------------
export function buildFleetCarrier(opts = {}) {
  const hullNumber = String(opts.hullNumber ?? '19');
  const name = opts.name ?? '沧岳';

  const root = new THREE.Group();
  root.name = `carrier-${hullNumber}`;

  // Shared vertex-colored material (white base so vertex colors show true)
  const paintMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.58,
    metalness: 0.24,
    color: 0xffffff
  });
  const lightMat = new THREE.MeshBasicMaterial({ vertexColors: true });

  const paintParts = [];
  const lightParts = [];
  const islandLowParts = []; // subset of island structure with y in [19.6, 42]
  const pAdd = (geo, color, o = {}) => {
    const part = { geo, color, ...o };
    paintParts.push(part);
    return part;
  };
  const iAdd = (geo, color, o = {}) => {
    const part = { geo, color, ...o };
    paintParts.push(part);
    islandLowParts.push(part);
    return part;
  };

  // --- 1. Hull below flight deck ---
  pAdd(buildHullGeometry());

  // Bulbous bow
  pAdd(new THREE.SphereGeometry(1, 28, 20), 0x8a2622, { x: 0, y: -7.5, z: 158, sx: 4.5, sy: 4.5, sz: 12 });

  // Props, shafts, rudders underwater stern
  for (const px of [-12.2, -5.4, 5.4, 12.2]) {
    const shaft = new THREE.CylinderGeometry(0.32, 0.32, 16, 10);
    shaft.rotateX(Math.PI / 2);
    pAdd(shaft, 0x5a6066, { x: px * 0.92, y: -7.6, z: -148 });
    const hub = new THREE.CylinderGeometry(0.55, 0.85, 1.5, 14);
    hub.rotateX(Math.PI / 2);
    pAdd(hub, 0x7a6438, { x: px, y: -7.6, z: -157.2 });
    for (let b = 0; b < 5; b++) {
      const ang = (b / 5) * Math.PI * 2;
      pAdd(new THREE.BoxGeometry(0.55, 2.3, 0.14), 0x7a6438, {
        x: px + Math.sin(ang) * 1.05, y: -7.6 + Math.cos(ang) * 1.05, z: -157.4, rz: -ang
      });
    }
    pAdd(new THREE.BoxGeometry(0.35, 4.6, 3.2), 0x8a2622, { x: px, y: -7.4, z: -160.2 });
  }

  // Overhang corbel brackets + galleries + life rafts + strakes + coaming along sides
  const sideStationsZ = [];
  for (let z = -150; z <= 122; z += 9) sideStationsZ.push(z);

  // Inner coaming / overhang closure boxes between hull top and deck slab along perimeter
  const insetWall = offsetPolygonInward(DECK_OUTLINE, 5.5);
  for (let i = 0; i < insetWall.length; i++) {
    const a = insetWall[i], b = insetWall[(i + 1) % insetWall.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 2) continue;
    const mx = (a[0] + b[0]) * 0.5, mz = (a[1] + b[1]) * 0.5;
    // only where outside hull top half-beam
    const hb = hullHalfBeamAt(Math.max(-164, Math.min(166, mz)), DECK_BOTTOM);
    if (Math.abs(mx) > hb - 1.5) {
      pAdd(new THREE.BoxGeometry(0.5, 3.4, len + 0.4), 0x7d8792, {
        x: mx, y: 17.1, z: mz, ry: Math.atan2(dx, dz)
      });
    }
  }

  for (const side of [-1, 1]) {
    // Long rubbing strakes / gallery ledges following hull flare
    for (const level of [4.5, 11.2, 15.6]) {
      for (let z = -150; z < 118; z += 8) {
        const z2 = Math.min(120, z + 8);
        const x1 = side * (hullHalfBeamAt(z, level) + 0.22);
        const x2 = side * (hullHalfBeamAt(z2, level) + 0.22);
        const mx = (x1 + x2) * 0.5, mz = (z + z2) * 0.5;
        const len = Math.hypot(x2 - x1, z2 - z);
        pAdd(new THREE.BoxGeometry(0.45, 0.32, len + 0.15), level > 14 ? 0x7a848e : 0x7f8993, {
          x: mx, y: level, z: mz, ry: Math.atan2(x2 - x1, z2 - z)
        });
      }
    }

    // Corbel brackets under flight-deck overhang from hull side out toward deck edge
    for (const z of sideStationsZ) {
      const hb = hullHalfBeamAt(z, 15);
      const deckEdgeX = side > 0
        ? (z < -134 ? 26 : z < -20 ? 34.5 : 35.2)
        : (z < -134 ? -34 : -37.2);
      const reach = Math.max(2.5, Math.abs(deckEdgeX) - hb + 0.5);
      const cx = side * (hb + reach * 0.5 - 0.2);
      // horizontal corbel arm at y = 17.6
      pAdd(new THREE.BoxGeometry(reach, 0.65, 0.9), 0x8f99a4, { x: cx, y: 17.7, z });
      // angled diagonal brace from hull lower point out to outer tip
      pAdd(new THREE.BoxGeometry(reach * 1.25, 0.45, 0.7), 0x8a949e, {
        x: side * (hb + reach * 0.42), y: 15.7, z, rz: side * 0.62
      });
      // vertical outer gusset under deck edge
      pAdd(new THREE.BoxGeometry(0.45, 2.6, 0.9), 0x87919b, { x: side * (hb + reach - 0.4), y: 17.5, z });
    }

    // Life-raft canisters on gallery ledges at y ~ 12.4 and hangar panel plates
    for (let z = -138; z <= 96; z += 5.2) {
      const hb12 = hullHalfBeamAt(z, 12.4);
      // ledge
      pAdd(new THREE.BoxGeometry(1.7, 0.22, 4.4), 0x7d8791, { x: side * (hb12 + 0.75), y: 11.85, z });
      for (const dz of [-1.05, 1.05]) {
        const can = new THREE.CylinderGeometry(0.42, 0.42, 1.25, 12);
        can.rotateZ(Math.PI / 2);
        pAdd(can, 0xd7dee5, { x: side * (hb12 + 0.85), y: 12.4, z: z + dz });
      }
    }
    for (let z = -132; z <= 92; z += 11.2) {
      const yMid = 7.8;
      const hb = hullHalfBeamAt(z, yMid);
      pAdd(new THREE.BoxGeometry(0.16, 4.6, 6.2), 0x86909a, { x: side * (hb + 0.04), y: yMid, z });
      pAdd(new THREE.BoxGeometry(0.24, 0.28, 6.4), 0x6f7882, { x: side * (hb + 0.08), y: yMid + 2.4, z });
    }
  }

  // Anchor hawse pockets & anchors near bow (both sides)
  for (const side of [-1, 1]) {
    const zA = 130;
    const hb = hullHalfBeamAt(zA, 13.5);
    pAdd(new THREE.BoxGeometry(0.5, 2.6, 3.4), 0x1c2228, { x: side * (hb + 0.05), y: 13.5, z: zA });
    pAdd(new THREE.BoxGeometry(0.4, 2.2, 0.45), 0x2b3138, { x: side * (hb + 0.3), y: 13.2, z: zA });
    pAdd(new THREE.BoxGeometry(0.42, 0.45, 2.1), 0x2b3138, { x: side * (hb + 0.32), y: 12.3, z: zA });
  }

  // Closed stern transom bulkhead, stern support blocks & fantail platform (z ~ -164..-166)
  pAdd(new THREE.BoxGeometry(42.5, 11.5, 1.6), 0x8f99a4, { x: -3.5, y: 13.05, z: -164.2 });
  pAdd(new THREE.BoxGeometry(52, 5.4, 2.6), 0x8f99a4, { x: -3.0, y: 16.1, z: -164.6 });
  pAdd(new THREE.BoxGeometry(34, 0.65, 5.2), 0x8f99a4, { x: -3.0, y: 15.4, z: -163.4 }); // fantail platform
  // Stern support blocks from fantail up to deck underside
  for (const sx of [-20, -11, -2, 7, 16]) {
    pAdd(new THREE.BoxGeometry(2.4, 3.4, 2.2), 0x7d8792, { x: sx, y: 17.1, z: -164.8 });
  }
  // Stern railing on fantail
  for (let x = -19; x <= 13; x += 2) {
    pAdd(new THREE.BoxGeometry(0.08, 1.0, 0.08), 0xc4ccd4, { x, y: 16.2, z: -165.8 });
  }
  pAdd(new THREE.BoxGeometry(33, 0.08, 0.08), 0xc4ccd4, { x: -3, y: 16.7, z: -165.8 });

  // --- 2. Flight deck slab + underside + top surface ---
  const { slab, under, topGeo } = buildDeckGeometries();
  pAdd(slab, 0x8d97a2);
  pAdd(under, 0x6f7882);

  const deckTexture = buildDeckTexture(hullNumber);
  const deckMat = new THREE.MeshStandardMaterial({
    map: deckTexture,
    roughness: 0.78,
    metalness: 0.08
  });
  const deckTopMesh = new THREE.Mesh(topGeo, deckMat);
  deckTopMesh.receiveShadow = true;
  deckTopMesh.userData.isDeckTop = true;
  root.add(deckTopMesh);

  // Deck-edge safety netting (posts tilted outward + 2 rails) along perimeter, inset 0.45m
  const netPoly = offsetPolygonInward(DECK_OUTLINE, 0.45);
  for (let i = 0; i < netPoly.length; i++) {
    const a = netPoly[i], b = netPoly[(i + 1) % netPoly.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1) continue;
    const nSeg = Math.max(1, Math.round(len / 4.6));
    for (let s = 0; s < nSeg; s++) {
      const t0 = s / nSeg, t1 = (s + 1) / nSeg;
      const p0 = [a[0] + dx * t0, a[1] + dz * t0];
      const p1 = [a[0] + dx * t1, a[1] + dz * t1];
      const mx = (p0[0] + p1[0]) * 0.5, mz = (p0[1] + p1[1]) * 0.5;
      const segLen = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
      const yaw = Math.atan2(p1[0] - p0[0], p1[1] - p0[1]);
      // post at p0 angled outward
      pAdd(new THREE.BoxGeometry(0.09, 1.15, 0.09), 0xb8c1ca, {
        x: p0[0] * 1.004, y: DECK_Y + 0.45, z: p0[1] * 1.0005, rz: -Math.sign(p0[0] || 1) * 0.42
      });
      for (const h of [0.85, 1.15]) {
        pAdd(new THREE.BoxGeometry(0.05, 0.05, segLen), 0xb8c1ca, {
          x: mx * 1.008, y: DECK_Y + h, z: mz * 1.001, ry: yaw
        });
      }
    }
  }

  // Sponson platforms under the 3 CIWS mounts + island decal backing plates
  const ciwsPositions = [
    [-36, 19.6, 50, 0.6],
    [-36, 19.6, -112, 2.2],
    [34, 19.6, 92, -0.5]
  ];
  for (const [cx, cy, cz, yaw] of ciwsPositions) {
    pAdd(new THREE.BoxGeometry(5.6, 1.0, 5.6), 0x8d97a2, { x: cx, y: cy - 0.5, z: cz });
    pAdd(new THREE.BoxGeometry(6.2, 0.5, 6.2), 0x7d8792, { x: cx, y: cy - 1.2, z: cz });
    // CIWS Phalanx base + dome + turret (merged into paintParts)
    pAdd(new THREE.CylinderGeometry(1.25, 1.45, 1.5, 16), 0xdde3e8, { x: cx, y: cy + 0.75, z: cz });
    pAdd(new THREE.SphereGeometry(1.05, 20, 14), 0xeef2f5, { x: cx, y: cy + 2.35, z: cz, sy: 1.12 });
    pAdd(new THREE.BoxGeometry(0.9, 0.9, 1.6), 0xd5dce2, { x: cx, y: cy + 1.85, z: cz + 0.75, ry: yaw });
    const barrel = new THREE.CylinderGeometry(0.11, 0.13, 1.9, 8);
    barrel.rotateX(Math.PI / 2 - 0.12);
    pAdd(barrel, 0x4a5158, { x: cx + Math.sin(yaw) * 1.1, y: cy + 1.95, z: cz + Math.cos(yaw) * 1.1, ry: yaw });
  }

  // Navigation lights + mast lights (emissive-style unlit vertex colors, 1 mesh)
  // Port +X red
  pAdd(new THREE.BoxGeometry(1.2, 0.5, 1.8), 0x7d8792, { x: 35.4, y: 21.2, z: 28 });
  lightParts.push({ geo: new THREE.BoxGeometry(0.55, 0.32, 0.9), color: 0xff2222, x: 36.05, y: 21.25, z: 28 });
  // Starboard -X green
  pAdd(new THREE.BoxGeometry(1.2, 0.5, 1.8), 0x7d8792, { x: -35.4, y: 21.2, z: 28 });
  lightParts.push({ geo: new THREE.BoxGeometry(0.55, 0.32, 0.9), color: 0x22ff44, x: -36.05, y: 21.25, z: 28 });
  lightParts.push({ geo: new THREE.BoxGeometry(0.5, 0.3, 0.8), color: 0x22ff44, x: -34.3, y: 45.2, z: 7 });
  // Mast red obstruction light + white lights
  lightParts.push({ geo: new THREE.SphereGeometry(0.36, 12, 8), color: 0xff2a22, x: -30.5, y: 64.3, z: -14 });
  lightParts.push({ geo: new THREE.SphereGeometry(0.3, 10, 8), color: 0xffffff, x: -28.5, y: 55.2, z: -3.5 });
  pAdd(new THREE.CylinderGeometry(0.07, 0.1, 2.8, 8), 0xb8c1ca, { x: 0, y: 21.0, z: 165.2 });
  lightParts.push({ geo: new THREE.SphereGeometry(0.28, 10, 8), color: 0xffffff, x: 0, y: 22.4, z: 165.2 });

  // --- 3. Island superstructure on starboard side ---
  // Base & low/mid tiers kept strictly inside x [-34.47, -23.0], z [-45, 23.1] for y <= 42
  iAdd(chamferBox(11.2, 68, 10.8, 66, 5.6, 0.25), 0x95a0ab, { x: -28.75, y: 19.6, z: -11 }); // y 19.6..25.2
  iAdd(chamferBox(10.5, 56, 10.0, 53, 5.8, 0.25), 0x8f99a4, { x: -28.8, y: 25.2, z: -11.5 }); // y 25.2..31
  iAdd(chamferBox(10.6, 40, 11.0, 40.8, 2.7, 0.18), 0x929ca7, { x: -28.75, y: 31.0, z: -3 }); // y 31..33.7
  iAdd(chamferBox(11.14, 40.9, 11.36, 41.3, 2.1, 0.12), 0x1b2d3c, { x: -28.75, y: 33.7, z: -3 }); // bridge window band y 33.7..35.8
  iAdd(chamferBox(11.4, 42.0, 11.4, 42.0, 0.8, 0.15), 0x9aa4ae, { x: -28.75, y: 35.8, z: -3 }); // bridge roof y 35.8..36.6 (min x -34.45)
  iAdd(chamferBox(8.6, 26, 8.3, 25.4, 4.6, 0.2), 0x949ea8, { x: -28.85, y: 36.6, z: -3 }); // upper cabin y 36.6..41.2
  iAdd(new THREE.BoxGeometry(8.55, 1.25, 25.5), 0x1b2d3c, { x: -28.85, y: 39.5, z: -3 }); // upper windows

  // Angled window mullions on main bridge front & port side for detail
  for (let z = -21; z <= 15; z += 3.2) {
    iAdd(new THREE.BoxGeometry(0.18, 1.9, 0.22), 0x6f7983, { x: -34.3, y: 34.75, z });
  }

  // Cantilevered bridge wings ABOVE y = 42.4 reaching x ~ -20 (centerline side)
  pAdd(new THREE.BoxGeometry(5.2, 0.8, 13), 0x95a0ab, { x: -22.6, y: 42.8, z: 2 }); // x in [-25.2, -20.0]
  pAdd(new THREE.BoxGeometry(4.9, 1.3, 12.6), 0x1b2d3c, { x: -22.7, y: 43.85, z: 2 });
  pAdd(new THREE.BoxGeometry(5.3, 0.6, 13.1), 0x9aa4ae, { x: -22.55, y: 44.8, z: 2 });
  // Starboard side bridge wing (symmetric)
  pAdd(new THREE.BoxGeometry(2.4, 0.8, 13), 0x95a0ab, { x: -33.4, y: 42.8, z: 2 });
  pAdd(new THREE.BoxGeometry(2.3, 1.3, 12.6), 0x1b2d3c, { x: -33.35, y: 43.85, z: 2 });
  pAdd(new THREE.BoxGeometry(2.5, 0.6, 13.1), 0x9aa4ae, { x: -33.35, y: 44.8, z: 2 });
  // Wing support struts (stay inside x >= -34.3 and y <= 42.4)
  iAdd(new THREE.BoxGeometry(1.8, 1.3, 11), 0x7d8792, { x: -33.2, y: 41.45, z: 2 });
  iAdd(new THREE.BoxGeometry(1.5, 1.3, 10), 0x7d8792, { x: -24.4, y: 41.45, z: 2 });

  // Funnel / exhaust stack aft of bridge with soot top
  iAdd(chamferBox(7.0, 13, 6.2, 11, 11.6, 0.3), 0x8f99a4, { x: -28.8, y: 31.0, z: -30 }); // y 31..42.6
  pAdd(chamferBox(6.3, 11.2, 6.0, 10.8, 1.1, 0.2), 0x23262a, { x: -28.8, y: 42.6, z: -30 });
  for (const dz of [-3, 0, 3]) {
    pAdd(new THREE.CylinderGeometry(0.85, 0.95, 1.8, 14), 0x2a2e33, { x: -28.8, y: 44.2, z: -30 + dz });
  }

  // SATCOM cylindrical white domes (kept inside y <= 42 & island box)
  for (const [sx, sy, sz] of [[-32.0, 38.2, -37], [-25.6, 38.2, 15]]) {
    iAdd(new THREE.CylinderGeometry(1.05, 1.15, 0.6, 16), 0x87919b, { x: sx, y: sy, z: sz });
    iAdd(new THREE.CylinderGeometry(1.0, 1.0, 1.8, 18), 0xeef2f5, { x: sx, y: sy + 1.2, z: sz });
    iAdd(new THREE.SphereGeometry(1.0, 18, 12, 0, Math.PI * 2, 0, Math.PI / 2), 0xeef2f5, { x: sx, y: sy + 2.1, z: sz });
  }

  // Mast tower rising to ~58 + yardarms + whip antennas
  iAdd(chamferBox(5.2, 6.4, 2.4, 3.2, 21.0, 0.2), 0x8f99a4, { x: -28.5, y: 36.6, z: -6 }); // base section y36.6..57.6 (inside x box!)
  // Cross-bracing bars on mast
  for (let y = 38; y <= 54; y += 3.2) {
    iAdd(new THREE.BoxGeometry(4.4 - (y - 38) * 0.14, 0.28, 5.4 - (y - 38) * 0.16), 0x7d8792, { x: -28.5, y, z: -6 });
  }
  // Yardarms (x within [-33.8, -23.2])
  pAdd(new THREE.BoxGeometry(10.6, 0.32, 0.42), 0x9aa4ae, { x: -28.5, y: 50.2, z: -6 });
  pAdd(new THREE.BoxGeometry(9.4, 0.26, 0.36), 0x9aa4ae, { x: -28.5, y: 53.4, z: -6 });
  for (const wx of [-33.4, -31.8, -25.2, -23.6]) {
    pAdd(new THREE.CylinderGeometry(0.04, 0.07, 6.5, 6), 0xb8c1ca, { x: wx, y: 53.4, z: -6 });
  }
  // Obstruction light pole + masthead light pole (offset from rotating radar)
  pAdd(new THREE.CylinderGeometry(0.09, 0.14, 7.0, 8), 0x9aa4ae, { x: -30.5, y: 60.8, z: -14 });
  pAdd(new THREE.BoxGeometry(3.2, 0.25, 3.2), 0x8f99a4, { x: -30.5, y: 57.3, z: -14 });
  pAdd(new THREE.BoxGeometry(3.0, 2.4, 3.0), 0x95a0ab, { x: -28.5, y: 56.4, z: -6 }); // radar pedestal

  // White spherical radomes (3) with pedestals
  const radomes = [
    [-28.8, 48.4, -16.5, 2.75],
    [-28.8, 46.8, 8.5, 2.4],
    [-28.8, 62.2, -12.5, 1.85]
  ];
  for (const [rx, ry, rz, r] of radomes) {
    pAdd(new THREE.CylinderGeometry(r * 0.72, r * 0.8, 1.6, 16), 0x8f99a4, { x: rx, y: ry - r - 0.4, z: rz });
    pAdd(new THREE.SphereGeometry(r, 24, 16), 0xeef2f5, { x: rx, y: ry, z: rz });
  }

  // Island hull number backing plates (merged into paint, seated into tier 1 wall)
  pAdd(new THREE.BoxGeometry(0.4, 4.2, 14), 0x8f99a4, { x: -34.28, y: 22.3, z: -10 }); // x in [-34.48, -34.08]
  iAdd(new THREE.BoxGeometry(5.2, 3.6, 0.9), 0x8f99a4, { x: -28.75, y: 22.3, z: 22.65 }); // z in [22.2, 23.1]

  // Compute islandBounds from low/mid tier parts (all vertices in y [19.6, 42] live in this box)
  const islandBounds = computePartsBox3(islandLowParts);

  // Static island parts that extend above y = 42 (mast upper brackets & struts) are already in paintParts.
  // Mast chamferBox from 36.6..57.6 has vertices up to 57.6; ensure its vertices inside y [19.6, 42] obey x box:
  // width at y=42 is ~4.7 => half 2.35 => x in [-30.85, -26.15], well inside [-35, -22.5].

  // --- Parked aircraft (12 folded-wing silhouettes, 1 merged mesh) ---
  const jetProto = buildFighterPrototypeGeometry();
  const jetInstances = [];
  const addJet = (x, z, yaw) => {
    const g = jetProto.clone();
    g.rotateY(yaw);
    g.translate(x, DECK_Y, z);
    jetInstances.push({ geo: g }); // color omitted -> preserves per-vertex colors
  };
  for (let i = 0; i < 6; i++) {
    const z = 20 + i * 16.0; // 20 .. 100, parallel parked row
    addJet(23.5, z, 0.16);
  }
  for (let i = 0; i < 6; i++) {
    const z = -140 + i * 16.0; // -140 .. -60, parallel parked row
    addJet(-25.5, z, -0.16);
  }
  jetProto.dispose();

  // --- Merge static batches into meshes ---
  const paintGeo = mergeParts(paintParts);
  const paintMesh = new THREE.Mesh(paintGeo, paintMat);
  paintMesh.castShadow = true;
  paintMesh.receiveShadow = true;
  paintMesh.name = 'carrier-paint';
  root.add(paintMesh);

  const aircraftGeo = mergeParts(jetInstances);
  for (const j of jetInstances) j.geo.dispose();
  const aircraftMesh = new THREE.Mesh(aircraftGeo, paintMat);
  aircraftMesh.castShadow = true;
  aircraftMesh.receiveShadow = true;
  aircraftMesh.name = 'carrier-parked-aircraft';
  root.add(aircraftMesh);

  const lightGeo = mergeParts(lightParts);
  const lightsMesh = new THREE.Mesh(lightGeo, lightMat);
  lightsMesh.name = 'carrier-lights';
  root.add(lightsMesh);

  // --- Radar group (rotates about Y when caller increments radarGroup.rotation.y) ---
  const radarGroup = new THREE.Group();
  radarGroup.position.set(-28.5, 57.5, -6);
  const radarParts = [
    { geo: new THREE.CylinderGeometry(1.1, 1.3, 0.8, 16), color: 0x7d8792, y: 0.4 },
    { geo: new THREE.BoxGeometry(8.6, 3.4, 0.45), color: 0x9aa4ae, y: 2.6, z: 0.2 },
    { geo: new THREE.BoxGeometry(8.2, 3.0, 0.12), color: 0x4d5864, y: 2.6, z: 0.46 },
    { geo: new THREE.BoxGeometry(9.0, 0.22, 0.9), color: 0x87919b, y: 0.95, z: 0.1 },
    { geo: new THREE.BoxGeometry(9.0, 0.22, 0.9), color: 0x87919b, y: 4.3, z: 0.1 }
  ];
  for (let x = -3.6; x <= 3.6; x += 1.8) {
    radarParts.push({ geo: new THREE.BoxGeometry(0.14, 3.4, 0.5), color: 0x7d8792, x, y: 2.6, z: -0.2 });
  }
  const radarGeo = mergeColored(radarParts);
  const radarMesh = new THREE.Mesh(radarGeo, paintMat);
  radarMesh.castShadow = true;
  radarGroup.add(radarMesh);
  root.add(radarGroup);

  // --- JBD groups (2 bow catapults), hinges at (x0, deckY + 0.05, 66), panels along -Z ---
  const jbdGroups = [];
  for (const cat of CATAPULTS) {
    const g = new THREE.Group();
    g.position.set(cat.x0, DECK_Y + 0.05, 66);
    const panelParts = [
      { geo: new THREE.BoxGeometry(12, 0.22, 5.4), color: 0x929ca7, y: 0.11, z: -2.7 },
      { geo: new THREE.CylinderGeometry(0.12, 0.12, 12.2, 12), color: 0x3c4249, y: 0.12, z: -0.16, rz: Math.PI / 2 },
      { geo: new THREE.BoxGeometry(11.6, 0.06, 0.25), color: 0xd8b032, y: 0.23, z: -5.2 }
    ];
    for (const rx of [-4.8, -2.4, 0, 2.4, 4.8]) {
      panelParts.push({ geo: new THREE.BoxGeometry(0.16, 0.08, 4.9), color: 0x7c868f, x: rx, y: 0.25, z: -2.7 });
    }
    const panelGeo = mergeColored(panelParts);
    const panelMesh = new THREE.Mesh(panelGeo, paintMat);
    panelMesh.castShadow = true;
    panelMesh.receiveShadow = true;
    panelMesh.name = 'jbd-panel';
    g.add(panelMesh);
    root.add(g);
    jbdGroups.push(g);
  }

  // --- Island hull number decals ---
  const decalSide = makeDecalPlane(hullNumber, 11, 3.3, '#eef2f5', null, 96);
  orientPlaneOutward(decalSide, new THREE.Vector3(-34.5, 22.3, -10), new THREE.Vector3(-1, 0, 0));
  decalSide.userData.noMerge = true;
  decalSide.receiveShadow = true;
  root.add(decalSide);

  const decalFront = makeDecalPlane(hullNumber, 4.6, 3.0, '#eef2f5', null, 96);
  orientPlaneOutward(decalFront, new THREE.Vector3(-28.75, 22.3, 23.12), new THREE.Vector3(0, 0, 1));
  decalFront.userData.noMerge = true;
  decalFront.receiveShadow = true;
  root.add(decalFront);

  const deckTextures = [deckTexture];
  if (decalSide.material.map) deckTextures.push(decalSide.material.map);
  if (decalFront.material.map) deckTextures.push(decalFront.material.map);

  root.updateMatrixWorld(true);

  let meshes = 0;
  let triangles = 0;
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    meshes++;
    const g = obj.geometry;
    triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });

  const dims = {
    deckY: DECK_Y,
    length: HULL_LEN,
    beam: DECK_BEAM,
    catapults: CATAPULTS.map((c) => ({ ...c })),
    landing: { ...LANDING, wireS: [...LANDING.wireS] }
  };

  return {
    root,
    radarGroup,
    jbdGroups,
    dims,
    hullNumber,
    name,
    deckTextures,
    stats: { meshes, triangles },
    islandBounds,
    deckOutline: DECK_OUTLINE.map(([x, z]) => [x, z]),
    deckMesh: deckTopMesh,
    paintMesh,
    materials: { paintMat, deckMat, lightMat }
  };
}

export default buildFleetCarrier;
