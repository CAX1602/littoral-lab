import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export function applyCreasedNormals(geometry, creaseAngleRad = 0.55) {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  const pos = g.attributes.position.array;
  const vCount = pos.length / 3;
  const triCount = vCount / 3;
  const faceNormals = new Float32Array(vCount * 3);
  for (let t = 0; t < triCount; t++) {
    const i = t * 9;
    const ax = pos[i], ay = pos[i + 1], az = pos[i + 2];
    const ux = pos[i + 3] - ax, uy = pos[i + 4] - ay, uz = pos[i + 5] - az;
    const vx = pos[i + 6] - ax, vy = pos[i + 7] - ay, vz = pos[i + 8] - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    for (let k = 0; k < 3; k++) {
      const o = t * 9 + k * 3;
      faceNormals[o] = nx;
      faceNormals[o + 1] = ny;
      faceNormals[o + 2] = nz;
    }
  }

  const qx = new Int32Array(vCount);
  const qy = new Int32Array(vCount);
  const qz = new Int32Array(vCount);
  const next = new Int32Array(vCount).fill(-1);
  const head = new Map();
  for (let v = 0; v < vCount; v++) {
    const x = Math.round(pos[v * 3] * 1000);
    const y = Math.round(pos[v * 3 + 1] * 1000);
    const z = Math.round(pos[v * 3 + 2] * 1000);
    qx[v] = x; qy[v] = y; qz[v] = z;
    const h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
    next[v] = head.get(h) ?? -1;
    head.set(h, v);
  }

  const creaseDot = Math.cos(creaseAngleRad);
  const normals = new Float32Array(vCount * 3);
  for (let v = 0; v < vCount; v++) {
    const fnBase = v * 3;
    const fnx = faceNormals[fnBase], fny = faceNormals[fnBase + 1], fnz = faceNormals[fnBase + 2];
    const x = qx[v], y = qy[v], z = qz[v];
    let sx = 0, sy = 0, sz = 0;
    const h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
    for (let u = head.get(h) ?? -1; u !== -1; u = next[u]) {
      if (u !== v && (qx[u] !== x || qy[u] !== y || qz[u] !== z)) continue;
      const ub = u * 3;
      const onx = faceNormals[ub], ony = faceNormals[ub + 1], onz = faceNormals[ub + 2];
      if (fnx * onx + fny * ony + fnz * onz >= creaseDot) {
        sx += onx; sy += ony; sz += onz;
      }
    }
    const len = Math.hypot(sx, sy, sz) || 1;
    normals[fnBase] = sx / len;
    normals[fnBase + 1] = sy / len;
    normals[fnBase + 2] = sz / len;
  }
  g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

export function applyBoxUV(geometry, scale = 0.25, offsetU = 0, offsetV = 0) {
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  const pos = geometry.attributes.position;
  const nor = geometry.attributes.normal;
  const uv = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const nx = Math.abs(nor.getX(i)), ny = Math.abs(nor.getY(i)), nz = Math.abs(nor.getZ(i));
    let u, v;
    if (ny >= nx && ny >= nz) { u = x; v = z; }
    else if (nx >= nz) { u = z; v = y; }
    else { u = x; v = y; }
    uv[i * 2] = u * scale + offsetU;
    uv[i * 2 + 1] = v * scale + offsetV;
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geometry;
}

export function loftRings(rings, creaseDeg = 26) {
  const positions = [];
  const pushTriOriented = (a, b, c, ref) => {
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const cx = (a.x + b.x + c.x) / 3 - ref.x;
    const cy = (a.y + b.y + c.y) / 3 - ref.y;
    const cz = (a.z + b.z + c.z) / 3 - ref.z;
    if (nx * cx + ny * cy + nz * cz < 0) {
      positions.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
    } else {
      positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    }
  };

  const m = rings[0].length;
  const ringCenters = rings.map((ring) => {
    let x = 0, y = 0, z = 0;
    for (const p of ring) { x += p.x; y += p.y; z += p.z; }
    return new THREE.Vector3(x / ring.length, y / ring.length, z / ring.length);
  });

  for (let r = 0; r < rings.length - 1; r++) {
    for (let i = 0; i < m; i++) {
      const j = (i + 1) % m;
      const a = rings[r][i];
      const b = rings[r][j];
      const c = rings[r + 1][j];
      const d = rings[r + 1][i];
      const axisRef = new THREE.Vector3(ringCenters[r].x, (a.y + d.y) * 0.5, ringCenters[r].z);
      pushTriOriented(a, b, c, axisRef);
      pushTriOriented(a, c, d, axisRef);
    }
  }

  // Bottom cap: normal should point down (-Y)
  const botRef = new THREE.Vector3(ringCenters[0].x, ringCenters[0].y - 10, ringCenters[0].z);
  const topRef = new THREE.Vector3(ringCenters[rings.length - 1].x, ringCenters[rings.length - 1].y + 10, ringCenters[rings.length - 1].z);
  const bot = rings[0];
  const top = rings[rings.length - 1];
  for (let i = 1; i < m - 1; i++) {
    pushTriOriented(bot[0], bot[i], bot[i + 1], botRef);
    pushTriOriented(top[0], top[i], top[i + 1], topRef);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  return applyCreasedNormals(g, (creaseDeg * Math.PI) / 180);
}

const CORNER_SIGNS = [
  [-1, -1], [1, -1], [1, 1], [-1, 1]
];

export function chamferBox(wBot, lBot, wTop, lTop, height, inset = 0.03) {
  const inR = Math.min(inset, height * 0.22, Math.min(wBot, wTop, lBot, lTop) * 0.2);
  const specs = [
    { y: 0, w: wBot - 2 * inR, l: lBot - 2 * inR },
    { y: inR, w: wBot, l: lBot },
    { y: height - inR, w: wTop, l: lTop },
    { y: height, w: wTop - 2 * inR, l: lTop - 2 * inR }
  ];
  const rings = specs.map((s) => CORNER_SIGNS.map(([sx, sz]) => new THREE.Vector3((sx * s.w) / 2, s.y, (sz * s.l) / 2)));
  return loftRings(rings, 28);
}

export function extrudeProfileZY(profileZY, width, bevelSize = 0.03) {
  const bevel = Math.min(bevelSize, width * 0.05);
  const bevelT = bevel * 1.2;
  const bodyDepth = width - 2 * bevelT;
  const shape = new THREE.Shape(profileZY.map(([z, y]) => new THREE.Vector2(z, y)));
  const raw = new THREE.ExtrudeGeometry(shape, {
    depth: bodyDepth,
    steps: 1,
    bevelEnabled: bevel > 0,
    bevelThickness: bevelT,
    bevelSize: bevel,
    bevelOffset: -bevel,
    bevelSegments: 2,
    curveSegments: 1
  });
  raw.translate(0, 0, -bodyDepth / 2);
  raw.rotateY(-Math.PI / 2);
  const g = applyCreasedNormals(raw, (32 * Math.PI) / 180);
  return g;
}

export function boxMesh(w, h, d, material, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  m.rotation.set(rx, ry, rz);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export function cylMesh(rTop, rBot, h, material, x = 0, y = 0, z = 0, axis = 'y', radial = 24, openEnded = false) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, radial, 1, openEnded), material);
  if (axis === 'x') m.rotation.z = -Math.PI / 2;
  else if (axis === 'z') m.rotation.x = Math.PI / 2;
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

export function tubeMesh(points, radius, material, tubularSegments = 32, radialSegments = 6) {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  const m = new THREE.Mesh(new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false), material);
  m.castShadow = true;
  return m;
}

function normalizeForMerge(geo, color) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (!g.attributes.normal) g.computeVertexNormals();
  const count = g.attributes.position.count;
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(g.attributes.position.array.slice(), 3));
  out.setAttribute('normal', new THREE.BufferAttribute(g.attributes.normal.array.slice(), 3));
  const uv = new Float32Array(count * 2);
  if (g.attributes.uv) uv.set(g.attributes.uv.array.subarray(0, count * 2));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (color !== undefined && color !== null) {
    const c = new THREE.Color(color);
    const cols = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      cols[i * 3] = c.r;
      cols[i * 3 + 1] = c.g;
      cols[i * 3 + 2] = c.b;
    }
    out.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }
  if (g !== geo) g.dispose();
  return out;
}

export function mergeColored(parts) {
  // parts: [{ geo, color, x?, y?, z?, rx?, ry?, rz?, sx?, sy?, sz? }]
  const geos = parts.map((p) => {
    const geo = normalizeForMerge(p.geo, p.color ?? 0xffffff);
    const mat = new THREE.Matrix4();
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(p.rx || 0, p.ry || 0, p.rz || 0));
    mat.compose(new THREE.Vector3(p.x || 0, p.y || 0, p.z || 0), q, new THREE.Vector3(p.sx || 1, p.sy || 1, p.sz || 1));
    geo.applyMatrix4(mat);
    if (p.geo !== geo) p.geo.dispose();
    return geo;
  });
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

export function orientPlaneOutward(mesh, position, normal) {
  const n = normal.clone().normalize();
  const up0 = new THREE.Vector3(0, 1, 0);
  const up = up0.clone().sub(n.clone().multiplyScalar(up0.dot(n))).normalize();
  const right = new THREE.Vector3().crossVectors(up, n).normalize();
  mesh.position.copy(position);
  mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up, n));
  return mesh;
}

export function mergeStaticDirectMeshes(group) {
  // Recurse into child Groups first (their local transforms stay intact)
  for (const child of [...group.children]) {
    if (child.isGroup && !child.isScene) mergeStaticDirectMeshes(child);
  }
  const buckets = new Map();
  for (const child of group.children) {
    if (!child.isMesh || child.isInstancedMesh || child.userData.noMerge) continue;
    if (Array.isArray(child.material)) continue;
    const key = `${child.material.uuid}|${child.castShadow ? 1 : 0}|${child.receiveShadow ? 1 : 0}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(child);
  }
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    const geos = [];
    const vc = Boolean(list[0].material.vertexColors);
    const baseColor = list[0].material.color || new THREE.Color(1, 1, 1);
    for (const m of list) {
      m.updateMatrix();
      const src = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      const clean = new THREE.BufferGeometry();
      clean.setAttribute('position', new THREE.BufferAttribute(src.attributes.position.array.slice(), 3));
      clean.setAttribute('normal', new THREE.BufferAttribute(src.attributes.normal.array.slice(), 3));
      const uv = new Float32Array((src.attributes.position.count) * 2);
      if (src.attributes.uv) uv.set(src.attributes.uv.array.subarray(0, uv.length));
      clean.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      if (vc || src.attributes.color) {
        const cnt = src.attributes.position.count;
        const cols = new Float32Array(cnt * 3);
        if (src.attributes.color) {
          cols.set(src.attributes.color.array.subarray(0, cnt * 3));
        } else {
          const mc = m.material.color || baseColor;
          for (let i = 0; i < cnt; i++) { cols[i * 3] = mc.r; cols[i * 3 + 1] = mc.g; cols[i * 3 + 2] = mc.b; }
        }
        clean.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      }
      if (src !== m.geometry) src.dispose();
      clean.applyMatrix4(m.matrix);
      geos.push(clean);
    }
    const mergedGeo = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!mergedGeo) continue;
    mergedGeo.computeBoundingSphere();
    const merged = new THREE.Mesh(mergedGeo, list[0].material);
    merged.castShadow = list[0].castShadow;
    merged.receiveShadow = list[0].receiveShadow;
    for (const m of list) group.remove(m);
    group.add(merged);
  }
  return group;
}

export function makeDecalPlane(text, w, h, fg = '#e8e4d4', bg = null, fontSize = 72) {
  if (typeof document === 'undefined') {
    return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: fg }));
  }
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (bg) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 256, 128);
  }
  ctx.fillStyle = fg;
  ctx.font = `bold ${fontSize}px "Arial Black", Impact, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 66);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.MeshStandardMaterial({
    map: tex,
    transparent: !bg,
    roughness: 0.75,
    metalness: 0.1,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    depthWrite: bg !== null
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  return mesh;
}
