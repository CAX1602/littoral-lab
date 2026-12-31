import * as THREE from 'three';
import { terrainHeight, slopeAt, PLATEAUS, coastLineX } from './terrain-math.js';
import { sampleRoads, mulberry32 } from './battle-layout.js';
import { mergeColored, mergeStaticDirectMeshes, chamferBox } from './geometry-utils.js';

function buildNonUniformGrid(xs, zs) {
  const nx = xs.length, nz = zs.length;
  const count = nx * nz;
  const pos = new Float32Array(count * 3);
  const col = new Float32Array(count * 3);
  const uv = new Float32Array(count * 2);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const idx = j * nx + i;
      const x = xs[i], z = zs[j];
      const h = terrainHeight(x, z);
      pos[idx * 3] = x;
      pos[idx * 3 + 1] = h;
      pos[idx * 3 + 2] = z;
      uv[idx * 2] = i / (nx - 1);
      uv[idx * 2 + 1] = j / (nz - 1);

      // Vertex color by elevation, slope and zone
      const slope = slopeAt(x, z, 3.0);
      const c = new THREE.Color();
      const noise = Math.sin(x * 0.071 + z * 0.053) * 0.5 + Math.cos(x * 0.037 - z * 0.091) * 0.5; // -1..1
      if (h < -0.35) {
        // Underwater sand / seabed
        c.setHex(0x6c7556).lerp(new THREE.Color(0x2c4c4c), Math.min(1, -h / 16));
      } else if (h < 2.6) {
        // Wet & dry sand beach
        c.setHex(h < 0.6 ? 0x8a8262 : 0xc2b184);
      } else if (slope > 0.52 || h > 48) {
        // Rocky slopes and mountain crags
        c.setHex(0x6f6c66).lerp(new THREE.Color(0x8f8c86), Math.min(1, (slope - 0.5) * 2));
      } else {
        // Grassland & meadows with forest variation
        c.setHex(0x4e6b36).lerp(new THREE.Color(0x6b8343), (noise + 1) * 0.35);
        if (h > 24) c.lerp(new THREE.Color(0x687252), Math.min(0.5, (h - 24) / 40));
      }
      // Concrete-grey tinge on plateau staging aprons (blended softly at inner edge)
      for (const p of PLATEAUS) {
        const r = Math.hypot(x - p.x, z - p.z);
        if (r < p.r0) {
          const apron = 1 - Math.min(1, r / p.r0);
          c.lerp(new THREE.Color(0x8b8a7d), Math.min(0.55, apron * 1.6));
        }
      }
      // Slight brightness jitter so terrain looks textured rather than flat
      const shade = 0.95 + noise * 0.06;
      col[idx * 3] = c.r * shade;
      col[idx * 3 + 1] = c.g * shade;
      col[idx * 3 + 2] = c.b * shade;
    }
  }
  const indices = [];
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      // Counter-clockwise viewed from above (+Y): a -> c -> b, b -> c -> d
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

function buildRoadsGeometry() {
  const lines = sampleRoads(5);
  const pos = [], norm = [], uv = [], idx = [];
  let base = 0;
  const halfW = 4.6;
  for (const pts of lines) {
    if (pts.length < 2) continue;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const pPrev = pts[Math.max(0, i - 1)];
      const pNext = pts[Math.min(pts.length - 1, i + 1)];
      const dx = pNext[0] - pPrev[0], dz = pNext[2] - pPrev[2];
      const len = Math.hypot(dx, dz) || 1;
      const nx = -dz / len, nz = dx / len; // perpendicular in XZ
      for (const s of [-1, 1]) {
        const vx = p[0] + nx * halfW * s;
        const vz = p[2] + nz * halfW * s;
        const vy = Math.max(terrainHeight(vx, vz), p[1] - 0.8) + 0.16;
        pos.push(vx, vy, vz);
        norm.push(0, 1, 0);
        uv.push(s > 0 ? 1 : 0, i * 0.2);
      }
      if (i < pts.length - 1) {
        const a = base + i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    base += pts.length * 2;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function distToRoadsApprox(x, z) {
  // Coarse distance check against main highway points for tree exclusion
  let best = 1e9;
  for (const [wx, wz] of [[-462, 430], [-440, 330], [-405, 230], [-365, 135], [-342, 35], [-335, -65], [-338, -165], [-365, -255], [-410, -330], [-430, -465]]) {
    best = Math.min(best, Math.hypot(x - wx, z - wz));
  }
  return best;
}

function buildTreesMesh(structures) {
  const rng = mulberry32(778899);
  const trunkGeo = new THREE.CylinderGeometry(0.28, 0.45, 3.2, 6);
  trunkGeo.translate(0, 1.6, 0);
  const cone1 = new THREE.ConeGeometry(2.5, 5.5, 7);
  cone1.translate(0, 5.2, 0);
  const cone2 = new THREE.ConeGeometry(1.9, 4.4, 7);
  cone2.translate(0, 7.6, 0);

  const withColor = (g, hex) => {
    const gg = g.index ? g.toNonIndexed() : g;
    const n = gg.attributes.position.count;
    const cols = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', gg.attributes.position.clone());
    out.setAttribute('normal', gg.attributes.normal.clone());
    out.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    return out;
  };
  const parts = [
    { geo: trunkGeo, color: 0x4d3b2a },
    { geo: cone1, color: 0x2f4f28 },
    { geo: cone2, color: 0x3d6331 }
  ];
  const treeGeo = mergeColored(parts);
  cone1.dispose(); cone2.dispose();

  const spots = [];
  for (let i = 0; i < 9000 && spots.length < 2400; i++) {
    const x = -1120 + rng() * 1280;
    const z = -1550 + rng() * 3100;
    const h = terrainHeight(x, z);
    if (h < 3.6 || h > 52) continue;
    if (slopeAt(x, z) > 0.5) continue;
    // Keep plateaus and beaches open
    let inPlateau = false;
    for (const p of PLATEAUS) {
      if (Math.hypot(x - p.x, z - p.z) < p.r0 + 38) { inPlateau = true; break; }
    }
    if (inPlateau) continue;
    // Exclude near structures and main highway
    if (distToRoadsApprox(x, z) < 34) continue;
    let nearStruct = false;
    for (const s of structures) {
      if (Math.hypot(x - s.x, z - s.z) < s.radius + 22) { nearStruct = true; break; }
    }
    if (nearStruct) continue;
    // Keep dense forest away from immediate beach corridor x > coastX - 110
    if (x > coastLineX(z) - 115) continue;
    spots.push([x, h, z, 0.75 + rng() * 0.85, rng() * Math.PI * 2]);
  }
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.02 });
  const mesh = new THREE.InstancedMesh(treeGeo, mat, spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), p = new THREE.Vector3();
  spots.forEach(([x, y, z, s, rot], i) => {
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot);
    sc.set(s, s * (0.9 + (i % 5) * 0.06), s);
    p.set(x, y - 0.15, z);
    m.compose(p, q, sc);
    mesh.setMatrixAt(i, m);
  });
  mesh.castShadow = false; // 2400 instanced tree shadows skip for perf, terrain shading carries depth
  mesh.receiveShadow = true;
  mesh.instanceMatrix.needsUpdate = true;
  return mesh;
}

// ---------- Structure models ----------
function buildStructureMesh(s, bodyMat) {
  const teamCol = s.team === 'blue' ? 0x2fa4ff : 0xff4738;
  const concrete = s.kind === 'bunker' ? 0x767a72 : 0x8d928f;
  const wall = s.kind === 'bunker' ? 0x7d8278 : 0xa4a8a6;
  const dark = 0x242b31;
  const roofC = s.kind === 'hangar' ? 0x6e787f : 0x7b8388;
  const parts = [];
  const push = (geo, color, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => parts.push({ geo, color, x, y, z, rx, ry, rz });

  // Foundation pad extends down into ground to handle slopes
  push(new THREE.BoxGeometry(s.w + 4, 7, s.d + 4), 0x747874, 0, -2.5, 0);

  if (s.kind === 'hq') {
    push(new THREE.BoxGeometry(s.w, 7.5, s.d), wall, 0, 3.75, 0);
    push(new THREE.BoxGeometry(s.w + 0.8, 0.7, s.d + 0.8), concrete, 0, 7.85, 0);
    push(new THREE.BoxGeometry(s.w * 0.55, 3.4, s.d * 0.55), wall, -1, 9.5, 0);
    // Dark window bands
    push(new THREE.BoxGeometry(s.w + 0.25, 1.1, s.d + 0.25), dark, 0, 5.2, 0);
    push(new THREE.BoxGeometry(s.w * 0.55 + 0.2, 0.8, s.d * 0.55 + 0.2), dark, -1, 10.0, 0);
    // Team roof stripe & flag pole
    push(new THREE.BoxGeometry(s.w * 0.7, 0.25, 1.4), teamCol, 0, 8.3, -6.5);
    push(new THREE.CylinderGeometry(0.1, 0.13, 10, 6), 0xbfc5c9, 8, 14.5, -5);
    push(new THREE.BoxGeometry(0.08, 1.35, 2.3), teamCol, 8.05, 18.3, -3.85);
    // Comms dishes / antennas
    push(new THREE.BoxGeometry(3.6, 0.4, 2.6), 0xe8ecef, -3, 11.6, 2);
    // Rooftop HVAC units & vents (break up flat roof silhouette)
    push(new THREE.BoxGeometry(2.8, 1.3, 2.2), 0xb8c0c6, -7, 8.8, 4.5);
    push(new THREE.BoxGeometry(2.2, 1.1, 2.0), 0xaab3ba, -4, 8.7, 5.5);
    push(new THREE.CylinderGeometry(0.9, 0.9, 0.5, 12), 0x5c666e, -7, 9.5, 4.5);
    push(new THREE.BoxGeometry(2.0, 1.0, 1.8), 0xb0b9bf, 7, 8.7, 4.2);
    // Helipad circle & H marking on front-left roof apron
    push(new THREE.RingGeometry(4.6, 5.2, 32), 0xe8e4d2, -4.5, 8.24, 0.5, -Math.PI / 2, 0, 0);
    push(new THREE.BoxGeometry(0.55, 0.06, 4.2), 0xe8e4d2, -5.9, 8.25, 0.5);
    push(new THREE.BoxGeometry(0.55, 0.06, 4.2), 0xe8e4d2, -3.1, 8.25, 0.5);
    push(new THREE.BoxGeometry(2.8, 0.06, 0.55), 0xe8e4d2, -4.5, 8.25, 0.5);
  } else if (s.kind === 'hangar') {
    push(new THREE.BoxGeometry(s.w, 6.2, s.d), wall, 0, 3.1, 0);
    // Curved barrel roof from cylinders half (use cylinder segment rotated along Z? Build stepped roof tiers)
    push(new THREE.BoxGeometry(s.w * 0.92, 1.8, s.d + 0.4), roofC, 0, 7.1, 0);
    push(new THREE.BoxGeometry(s.w * 0.68, 1.3, s.d + 0.5), roofC, 0, 8.6, 0);
    push(new THREE.BoxGeometry(s.w * 0.36, 0.8, s.d + 0.6), teamCol, 0, 9.6, 0);
    // Big dark door on +Z front
    push(new THREE.BoxGeometry(s.w * 0.72, 5.2, 0.4), 0x2c3339, 0, 2.6, s.d * 0.5 + 0.1);
    // Side skylights / vents
    for (let z = -s.d * 0.35; z <= s.d * 0.35; z += s.d * 0.35) {
      push(new THREE.BoxGeometry(1.2, 1.4, 2.4), 0x5d666d, s.w * 0.5 + 0.3, 6.2, z);
    }
  } else if (s.kind === 'fuel') {
    const r = s.w * 0.38;
    push(new THREE.CylinderGeometry(r, r, s.h, 24), 0xd7dad7, 0, s.h * 0.5, 0);
    push(new THREE.CylinderGeometry(r + 0.05, r + 0.05, 1.1, 24), teamCol, 0, s.h - 1.4, 0);
    push(new THREE.CylinderGeometry(r * 0.85, r, 0.7, 24), 0xc2c8ca, 0, s.h + 0.3, 0);
    // Containment bund walls
    const bw = s.w + 2.4;
    push(new THREE.BoxGeometry(bw, 1.6, 0.8), concrete, 0, 0.8, -bw * 0.5);
    push(new THREE.BoxGeometry(bw, 1.6, 0.8), concrete, 0, 0.8, bw * 0.5);
    push(new THREE.BoxGeometry(0.8, 1.6, bw), concrete, -bw * 0.5, 0.8, 0);
    push(new THREE.BoxGeometry(0.8, 1.6, bw), concrete, bw * 0.5, 0.8, 0);
    // Hazard yellow stripe on tank top
    push(new THREE.BoxGeometry(1.2, 0.3, r * 1.4), 0xe6bd2a, 0, s.h + 0.7, 0);
  } else if (s.kind === 'radar') {
    push(new THREE.BoxGeometry(s.w * 0.8, 4.2, s.d * 0.8), wall, 0, 2.1, 0);
    // Lattice tower legs
    const legX = 2.4;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      push(new THREE.BoxGeometry(0.42, s.h - 4, 0.42), 0x9aa4ab, sx * legX, 4 + (s.h - 4) * 0.5, sz * legX);
    }
    for (let yy = 6; yy < s.h - 1; yy += 3.2) {
      push(new THREE.BoxGeometry(legX * 2 + 0.4, 0.3, 0.3), 0x8a949b, 0, yy, legX);
      push(new THREE.BoxGeometry(legX * 2 + 0.4, 0.3, 0.3), 0x8a949b, 0, yy, -legX);
      push(new THREE.BoxGeometry(0.3, 0.3, legX * 2 + 0.4), 0x8a949b, legX, yy, 0);
      push(new THREE.BoxGeometry(0.3, 0.3, legX * 2 + 0.4), 0x8a949b, -legX, yy, 0);
    }
    push(new THREE.BoxGeometry(6.4, 0.5, 6.4), concrete, 0, s.h - 0.4, 0);
  } else if (s.kind === 'aa') {
    // Octagonal concrete pad
    push(new THREE.CylinderGeometry(s.radius + 1.5, s.radius + 2, 0.6, 8), concrete, 0, 0.3, 0);
    push(new THREE.CylinderGeometry(s.radius + 1.4, s.radius + 1.4, 0.12, 8), teamCol, 0, 0.65, 0);
    // Tracked TEL chassis
    push(new THREE.BoxGeometry(3.8, 1.4, 8.2), 0x3c4437, -1.6, 1.4, 0);
    push(new THREE.BoxGeometry(3.8, 1.4, 8.2), 0x3c4437, 1.6, 1.4, 0);
    push(new THREE.BoxGeometry(5.4, 1.5, 7.2), 0x58624a, 0, 2.5, 0);
    push(new THREE.BoxGeometry(2.2, 1.3, 2.6), 0x4b5540, 1.3, 3.7, 2.2);
    // 4 raised missile canisters (angled 35 deg upward)
    for (const cx of [-1.55, -0.52, 0.52, 1.55]) {
      push(new THREE.CylinderGeometry(0.45, 0.45, 6.8, 8), 0xdadfe2, cx, 6.0, -1.2, -0.62, 0, 0);
      push(new THREE.CylinderGeometry(0.47, 0.47, 0.4, 8), teamCol, cx, 8.8, -3.2, -0.62, 0, 0);
    }
    // Revetment earth berm ring segments (outside pad)
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * Math.PI * 2 + 0.2;
      if (Math.abs(Math.sin(a)) < 0.25) continue;
      push(new THREE.BoxGeometry(4.2, 2.2, 2.0), 0x6d6a50, Math.cos(a) * (s.radius + 3.8), 1.1, Math.sin(a) * (s.radius + 3.8), 0, -a, 0);
    }
  } else if (s.kind === 'bunker') {
    // Sloped concrete casemate
    const cg = chamferBox(s.w + 2, s.d + 2, s.w - 3, s.d - 2, s.h, 0.2);
    push(cg, concrete, 0, 0, 0);
    push(new THREE.BoxGeometry(s.w * 0.8, 0.9, s.d * 0.8), 0x686c63, 0, s.h + 0.2, 0);
    // Firing embrasure slit facing sea (+X)
    push(new THREE.BoxGeometry(0.6, 1.0, s.d * 0.68), 0x141719, s.w * 0.42, s.h * 0.58, 0);
    // Camouflage / team marker pennant on roof
    push(new THREE.CylinderGeometry(0.1, 0.1, 3.4, 6), 0xb8c0c4, -2, s.h + 1.8, -2);
    push(new THREE.BoxGeometry(0.1, 1.1, 1.9), teamCol, -2, s.h + 3.0, -1.05);
  }

  const merged = mergeColored(parts);
  const mesh = new THREE.Mesh(merged, bodyMat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function buildTerrainWorld(scene, structures) {
  const group = new THREE.Group();
  group.name = 'terrainWorld';
  scene.add(group);

  // Non-uniform grid: fine on land & coastal waters, coarser offshore to include outer isle
  const xs = [];
  for (let x = -1350; x <= 480; x += 9) xs.push(x);
  for (let x = 504; x <= 2260; x += 24) xs.push(x);
  const zs = [];
  for (let z = -1650; z <= 1950; z += 13) zs.push(z);

  const landGeo = buildNonUniformGrid(xs, zs);
  const landMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.01 });
  const landMesh = new THREE.Mesh(landGeo, landMat);
  landMesh.receiveShadow = true;
  landMesh.castShadow = false;
  group.add(landMesh);

  const roadMat = new THREE.MeshStandardMaterial({ color: 0x4d4f49, roughness: 0.94, metalness: 0.02 });
  const roadMesh = new THREE.Mesh(buildRoadsGeometry(), roadMat);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  const treeMesh = buildTreesMesh(structures);
  group.add(treeMesh);

  // Structures
  const structuresGroup = new THREE.Group();
  group.add(structuresGroup);
  const structEntries = new Map();
  for (const s of structures) {
    const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.14 });
    const sub = new THREE.Group();
    sub.position.set(s.x, s.y, s.z);
    // Rotate bunkers so +X slit faces sea: already +X built; face AA slightly varied
    if (s.kind === 'aa') sub.rotation.y = (s.x * 0.13) % 0.6;
    const bodyMesh = buildStructureMesh(s, bodyMat);
    sub.add(bodyMesh);
    let radarDish = null;
    if (s.kind === 'radar' || s.kind === 'aa') {
      radarDish = new THREE.Group();
      if (s.kind === 'radar') {
        radarDish.position.set(0, s.h + 2.0, 0);
        const dishParts = [
          { geo: new THREE.BoxGeometry(8.6, 4.2, 0.5), color: 0xd6dce0 },
          { geo: new THREE.BoxGeometry(9.0, 0.4, 0.9), color: 0x7a858d, y: 2.2 },
          { geo: new THREE.BoxGeometry(9.0, 0.4, 0.9), color: 0x7a858d, y: -2.2 },
          { geo: new THREE.CylinderGeometry(0.5, 0.7, 1.8, 8), color: 0x68737b, y: -2.6 }
        ];
        const dm = new THREE.Mesh(mergeColored(dishParts), bodyMat);
        dm.castShadow = true;
        radarDish.add(dm);
      } else {
        radarDish.position.set(-3.2, 5.2, 2.2);
        const m = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.9, 0.5), bodyMat);
        m.position.y = 1.4;
        radarDish.add(m);
      }
      sub.add(radarDish);
    }
    structuresGroup.add(sub);
    structEntries.set(s.id, { s, group: sub, bodyMesh, bodyMat, radarDish, wreckApplied: false });
  }

  function syncStructures(currentStructures, dt, time) {
    for (const s of currentStructures) {
      const e = structEntries.get(s.id);
      if (!e) continue;
      if (!s.alive && !e.wreckApplied) {
        e.wreckApplied = true;
        e.bodyMat.color.setHex(0x383430);
        e.bodyMesh.scale.y = 0.38;
        e.bodyMesh.rotation.z = 0.06;
        if (e.radarDish) e.radarDish.visible = false;
      }
      if (s.alive && e.radarDish) {
        e.radarDish.rotation.y += dt * (s.kind === 'radar' ? 1.1 : 2.2);
      }
      // Night window glow subtle not needed; time kept for API completeness
      void time;
    }
  }

  function resetStructureVisuals(currentStructures) {
    for (const s of currentStructures) {
      const e = structEntries.get(s.id);
      if (!e) continue;
      e.wreckApplied = false;
      e.bodyMat.color.setHex(0xffffff);
      e.bodyMesh.scale.y = 1;
      e.bodyMesh.rotation.z = 0;
      if (e.radarDish) e.radarDish.visible = true;
    }
  }

  return { group, landMesh, landMat, roadMesh, treeMesh, structuresGroup, structEntries, syncStructures, resetStructureVisuals };
}
