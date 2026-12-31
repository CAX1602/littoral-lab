import assert from 'node:assert/strict';
import * as THREE from 'three';
import { buildFleetCarrier, ELEVATORS, pointInDeckOutline } from '../src/fleet-carrier.js';

function pointInPolygon(x, z, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], zi = poly[i][1];
    const xj = poly[j][0], zj = poly[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function countMeshesAndTris(root) {
  let meshes = 0, triangles = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    const g = o.geometry;
    triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
  });
  return { meshes, triangles };
}

const specs = [
  { hullNumber: '19', name: '沧岳' },
  { hullNumber: '21', name: '远岳' },
  { hullNumber: '23', name: '镇岳' }
];

assert.equal(typeof document, 'undefined', 'smoke test must run in Node without document');
const carriers = specs.map((s) => buildFleetCarrier(s));

// 1. Construction, fields, dims
for (let i = 0; i < carriers.length; i++) {
  const c = carriers[i];
  const s = specs[i];
  assert.ok(c.root && c.root.isGroup, 'root is Group');
  assert.equal(c.root.position.length(), 0, 'origin at waterline (0,0,0)');
  assert.ok(c.root.rotation.x === 0 && c.root.rotation.y === 0 && c.root.rotation.z === 0, 'faces +Z unrotated');
  assert.equal(c.hullNumber, s.hullNumber);
  assert.equal(c.name, s.name);
  assert.equal(c.dims.deckY, 19.6);
  assert.equal(c.dims.length, 332);
  assert.equal(c.dims.beam, 74);
  assert.deepEqual(c.dims.catapults, [
    { x0: -13, z0: 80, dx: 0, dz: 1, stroke: 78 },
    { x0: 4.5, z0: 80, dx: 0, dz: 1, stroke: 78 }
  ]);
  assert.deepEqual(c.dims.landing, {
    angleDeg: 9, ox: -1.0, oz: -110.0, sStart: -53, sEnd: 103, sTd: -22, wireS: [-40, -28, -16, -4]
  });
}

for (let idx = 0; idx < carriers.length; idx++) {
  const c = carriers[idx];
  const label = `[carrier ${c.hullNumber}]`;

  // 2. Mesh & triangle budget
  const actual = countMeshesAndTris(c.root);
  assert.ok(actual.meshes <= 18, `${label} mesh count ${actual.meshes} <= 18`);
  assert.equal(c.stats.meshes, actual.meshes, `${label} stats.meshes matches traversal`);
  assert.equal(c.stats.triangles, actual.triangles, `${label} stats.triangles matches traversal`);
  assert.ok(actual.triangles >= 35000 && actual.triangles <= 110000, `${label} triangles ${actual.triangles} in [35000, 110000]`);

  // 3. NaN-free positions/normals, normal length > 0.5
  let vertTotal = 0;
  c.root.traverse((o) => {
    if (!o.isMesh) return;
    const pos = o.geometry.attributes.position;
    const nor = o.geometry.attributes.normal;
    assert.ok(pos, `${label} mesh has position attribute`);
    assert.ok(nor, `${label} mesh has normal attribute`);
    const pa = pos.array, na = nor.array;
    for (let i = 0; i < pa.length; i++) assert.ok(Number.isFinite(pa[i]), `${label} finite position component`);
    for (let i = 0; i < na.length; i += 3) {
      const nx = na[i], ny = na[i + 1], nz = na[i + 2];
      const len = Math.hypot(nx, ny, nz);
      assert.ok(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz) && len > 0.5, `${label} valid normal length ${len}`);
    }
    vertTotal += pos.count;
  });
  assert.ok(vertTotal > 1000);

  // 4. Island bounds
  assert.ok(c.islandBounds && c.islandBounds.isBox3, `${label} islandBounds is Box3`);
  const ib = c.islandBounds;
  assert.ok(ib.min.x >= -35.0 && ib.max.x <= -22.5, `${label} islandBounds x [${ib.min.x.toFixed(2)}, ${ib.max.x.toFixed(2)}] inside [-35, -22.5]`);
  assert.ok(ib.min.z >= -46.5 && ib.max.z <= 24.5, `${label} islandBounds z [${ib.min.z.toFixed(2)}, ${ib.max.z.toFixed(2)}] inside [-46.5, 24.5]`);
  assert.ok(ib.min.x >= -34.5 && ib.max.x <= -22.8 && ib.min.z >= -46.0 && ib.max.z <= 24.0, `${label} island base also inside strict footprint [-34.5,-22.8]x[-46,24]`);
  assert.ok(ib.max.x < -22.0, `${label} island clear of catapult 1 safety corridor (x >= -22)`);

  // 5. Catapult & landing points inside deck outline polygon
  const poly = c.deckOutline;
  assert.ok(Array.isArray(poly) && poly.length > 10);
  for (const cat of c.dims.catapults) {
    const zEnd = cat.z0 + (cat.dz !== 0 ? cat.stroke * cat.dz : 0);
    const xEnd = cat.x0 + (cat.dx !== 0 ? cat.stroke * cat.dx : 0);
    assert.ok(pointInPolygon(cat.x0, cat.z0, poly), `${label} cat start (${cat.x0}, ${cat.z0}) on deck`);
    assert.ok(pointInPolygon(xEnd, zEnd, poly), `${label} cat end (${xEnd}, ${zEnd}) on deck`);
  }
  const L = c.dims.landing;
  const a = (L.angleDeg * Math.PI) / 180;
  const lp = (s, off = 0) => [L.ox + Math.sin(a) * s + Math.cos(a) * off, L.oz + Math.cos(a) * s - Math.sin(a) * off];
  const requiredS = [L.sStart, L.sTd, 0, ...L.wireS, L.sEnd];
  for (const s of requiredS) {
    const [x, z] = lp(s);
    assert.ok(pointInPolygon(x, z, poly), `${label} landing point s=${s} (${x.toFixed(2)}, ${z.toFixed(2)}) inside deck`);
  }
  // Every 2m along full centerline and strip half-width 12.5m inside outline
  for (let s = L.sStart; s <= L.sEnd + 1e-6; s += 2) {
    for (const off of [0, -12.5, 12.5]) {
      const [x, z] = lp(s, off);
      assert.ok(pointInPolygon(x, z, poly), `${label} strip point s=${s.toFixed(1)} off=${off} (${x.toFixed(2)}, ${z.toFixed(2)}) inside deck`);
    }
  }
  // Perpendicular vector check: (cos a, 0, -sin a) dot (sin a, 0, cos a) == 0
  assert.ok(Math.abs(Math.cos(a) * Math.sin(a) + (-Math.sin(a)) * Math.cos(a)) < 1e-12);
  // Angled strip angles toward port +X going forward +Z
  assert.ok(Math.sin(a) > 0 && Math.cos(a) > 0, `${label} strip dx/ds > 0, dz/ds > 0`);
  // Stern width at sStart covers at least x in [-28, 22]
  const [, zSternLand] = lp(L.sStart);
  assert.ok(pointInPolygon(-28, zSternLand, poly) && pointInPolygon(22, zSternLand, poly), `${label} stern landing latitude width covers [-28, 22]`);

  // 6. JBD groups & kinematics
  assert.equal(c.jbdGroups.length, 2, `${label} 2 jbd groups`);
  for (let j = 0; j < 2; j++) {
    const g = c.jbdGroups[j];
    const cat = c.dims.catapults[j];
    assert.ok(g.isGroup);
    assert.equal(g.parent, c.root);
    assert.ok(Math.abs(g.position.x - cat.x0) < 1e-6 && Math.abs(g.position.y - (c.dims.deckY + 0.05)) < 1e-6 && Math.abs(g.position.z - 66) < 1e-6);

    g.rotation.x = 0;
    c.root.updateMatrixWorld(true);
    const panelMesh = g.children.find((ch) => ch.isMesh);
    assert.ok(panelMesh, `${label} JBD ${j} has panel mesh`);
    panelMesh.geometry.computeBoundingBox();
    const bb = panelMesh.geometry.boundingBox;
    assert.ok(Math.abs(bb.min.z - (-5.4)) < 0.05, `${label} panel local min z ~ -5.4 (got ${bb.min.z.toFixed(3)})`);

    // Panel world z max at rest <= 66.2 and y on deck
    const pa = panelMesh.geometry.attributes.position;
    const v = new THREE.Vector3();
    let maxWorldZ = -Infinity, minWorldY = Infinity;
    for (let k = 0; k < pa.count; k++) {
      v.fromBufferAttribute(pa, k).applyMatrix4(panelMesh.matrixWorld);
      if (v.z > maxWorldZ) maxWorldZ = v.z;
      if (v.y < minWorldY) minWorldY = v.y;
    }
    assert.ok(maxWorldZ <= 66.2, `${label} resting JBD max world z ${maxWorldZ.toFixed(3)} <= 66.2`);
    assert.ok(minWorldY >= c.dims.deckY && minWorldY < c.dims.deckY + 0.3, `${label} resting JBD sits on deck (min y ${minWorldY.toFixed(3)})`);

    const tipRest = g.localToWorld(new THREE.Vector3(0, 0, -5.4));
    g.rotation.x = 0.8;
    c.root.updateMatrixWorld(true);
    const tipUp = g.localToWorld(new THREE.Vector3(0, 0, -5.4));
    assert.ok(tipUp.y > tipRest.y + 2.0, `${label} JBD tip y rises with rotation.x=0.8 (${tipRest.y.toFixed(2)} -> ${tipUp.y.toFixed(2)})`);
    assert.ok(tipUp.z < 66, `${label} JBD tip z stays behind hinge (${tipUp.z.toFixed(2)} < 66)`);
    // Panel mesh own vertex y also rises
    g.rotation.x = 0;
    g.updateMatrixWorld(true);
    const localTipVert = new THREE.Vector3(0, 0.11, bb.min.z).applyMatrix4(panelMesh.matrixWorld);
    g.rotation.x = 0.8;
    g.updateMatrixWorld(true);
    const worldTipVert = new THREE.Vector3(0, 0.11, bb.min.z).applyMatrix4(panelMesh.matrixWorld);
    assert.ok(worldTipVert.y > localTipVert.y + 2.0, `${label} mesh vertex world y increases`);

    g.rotation.x = 0;
    c.root.updateMatrixWorld(true);
    const tipReset = g.localToWorld(new THREE.Vector3(0, 0, -5.4));
    assert.ok(Math.abs(tipReset.y - tipRest.y) < 1e-6 && Math.abs(tipReset.z - tipRest.z) < 1e-6, `${label} JBD reset restores rest pose`);
  }

  // 7. Radar group rotation
  assert.ok(c.radarGroup && c.radarGroup.isGroup, `${label} radarGroup exists`);
  assert.equal(c.radarGroup.parent, c.root, `${label} radarGroup child of root`);
  assert.ok(c.radarGroup.children.some((ch) => ch.isMesh), `${label} radarGroup has antenna mesh`);
  c.root.updateMatrixWorld(true);
  const staticBefore = c.paintMesh.matrixWorld.clone();
  const hullSampleBefore = new THREE.Vector3(0, 10, 0).applyMatrix4(c.paintMesh.matrixWorld);
  const offAxis = new THREE.Vector3(4, 2.6, 0);
  const rBefore = c.radarGroup.localToWorld(offAxis.clone());
  const mBefore = c.radarGroup.children[0].matrixWorld.elements.slice();
  c.radarGroup.rotation.y += 0.7;
  c.root.updateMatrixWorld(true);
  const mAfter = c.radarGroup.children[0].matrixWorld.elements;
  let maxDiff = 0;
  for (let k = 0; k < 16; k++) maxDiff = Math.max(maxDiff, Math.abs(mAfter[k] - mBefore[k]));
  assert.ok(maxDiff > 1e-4, `${label} rotating radarGroup changes child world matrix (diff ${maxDiff})`);
  const rAfter = c.radarGroup.localToWorld(offAxis.clone());
  assert.ok(rBefore.distanceTo(rAfter) > 1.0, `${label} radar point orbits mast axis`);
  const hullSampleAfter = new THREE.Vector3(0, 10, 0).applyMatrix4(c.paintMesh.matrixWorld);
  assert.ok(hullSampleBefore.distanceTo(hullSampleAfter) < 1e-9, `${label} static hull unmoved by radar rotation`);
  assert.ok(staticBefore.elements.every((e, k) => Math.abs(e - c.paintMesh.matrixWorld.elements[k]) < 1e-9));
  c.radarGroup.rotation.y = 0;
  c.root.updateMatrixWorld(true);

  // 9. Flight deck top surface normal +Y and y = 19.6
  const topMesh = c.deckMesh || c.root.children.find((m) => m.isMesh && m.userData.isDeckTop);
  assert.ok(topMesh && topMesh.isMesh, `${label} deck top mesh found`);
  const tGeo = topMesh.geometry;
  const tp = tGeo.attributes.position;
  const tu = tGeo.attributes.uv;
  const tn = tGeo.attributes.normal;
  assert.ok(tu && tn, `${label} deck top has UVs and normals`);
  for (let i = 0; i < tn.count; i++) assert.ok(tn.getY(i) > 0.99, `${label} deck top normal attribute ny > 0.99`);
  let maxY = -Infinity, minY = Infinity, maxZ = -Infinity, minZ = Infinity, maxX = -Infinity, minX = Infinity;
  const faceNormal = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const tIdx = tGeo.index;
  const triCount = tIdx ? tIdx.count / 3 : tp.count / 3;
  for (let t = 0; t < triCount; t++) {
    const ia = tIdx ? tIdx.getX(t * 3) : t * 3;
    const ib2 = tIdx ? tIdx.getX(t * 3 + 1) : t * 3 + 1;
    const ic = tIdx ? tIdx.getX(t * 3 + 2) : t * 3 + 2;
    vA.fromBufferAttribute(tp, ia);
    vB.fromBufferAttribute(tp, ib2);
    vC.fromBufferAttribute(tp, ic);
    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    faceNormal.crossVectors(e1, e2).normalize();
    assert.ok(faceNormal.y > 0.99, `${label} deck top face normal ny=${faceNormal.y.toFixed(5)} > 0.99`);
  }
  for (let i = 0; i < tp.count; i++) {
    const x = tp.getX(i), y = tp.getY(i), z = tp.getZ(i);
    maxY = Math.max(maxY, y); minY = Math.min(minY, y);
    maxZ = Math.max(maxZ, z); minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x); minX = Math.min(minX, x);
    const eu = (x - -40) / 80;
    const ev = 1 - (z - -167) / 334;
    assert.ok(Math.abs(tu.getX(i) - eu) < 1e-5 && Math.abs(tu.getY(i) - ev) < 1e-5, `${label} deck UV matches ship (x,z)`);
  }
  assert.ok(Math.abs(maxY - 19.6) <= 0.01 && Math.abs(minY - 19.6) <= 0.01, `${label} deck top y = 19.6`);
  assert.ok(Math.abs((maxZ - minZ) - 332) < 1e-3, `${label} deck length ${(maxZ - minZ).toFixed(2)} == 332`);
  assert.ok(Math.abs((maxX - minX) - 74) < 1e-3, `${label} deck width ${(maxX - minX).toFixed(2)} == 74`);

  // Extra sanity: hull side normals point outward & tricolor hull bands exist on shared mesh
  const pp = c.paintMesh.geometry.attributes.position;
  const pn = c.paintMesh.geometry.attributes.normal;
  const pc = c.paintMesh.geometry.attributes.color;
  assert.ok(pc, `${label} paint mesh has vertex colors`);
  let sideCount = 0, outwardSum = 0, redVerts = 0, blackVerts = 0, grayVerts = 0;
  const hullGray = new THREE.Color(0x8f99a4);
  for (let i = 0; i < pp.count; i++) {
    const x = pp.getX(i), y = pp.getY(i), z = pp.getZ(i);
    if (Math.abs(pc.getX(i) - hullGray.r) < 1e-4 && y > 5 && y < 12 && Math.abs(z) < 90 && Math.abs(x) > 17) {
      sideCount++;
      outwardSum += Math.sign(x) * pn.getX(i);
    }
    const r = pc.getX(i), g = pc.getY(i), b = pc.getZ(i);
    if (r > g * 2 && r > b * 2) redVerts++;
    if (r < 0.03 && g < 0.03 && b < 0.035) blackVerts++;
    if (r > 0.2 && g > 0.22 && b > 0.25 && Math.abs(r - g) < 0.06) grayVerts++;
  }
  assert.ok(sideCount > 50 && outwardSum / sideCount > 0.85, `${label} hull side normals outward (ratio ${(outwardSum / sideCount).toFixed(3)})`);
  assert.ok(redVerts > 100 && blackVerts > 50 && grayVerts > 500, `${label} hull bands red/black/haze-gray present (${redVerts}/${blackVerts}/${grayVerts})`);

  // Extra: parked aircraft sit on deck (min y = deckY), inside outline, clear of tracks/strip/elevators
  const acMesh = c.root.getObjectByName('carrier-parked-aircraft');
  assert.ok(acMesh && acMesh.isMesh, `${label} parked aircraft merged mesh exists`);
  const ap = acMesh.geometry.attributes.position;
  let acMinY = Infinity, acOutside = 0, acCat = 0, acLand = 0, acElev = 0;
  const la = (L.angleDeg * Math.PI) / 180;
  for (let i = 0; i < ap.count; i++) {
    const x = ap.getX(i), y = ap.getY(i), z = ap.getZ(i);
    acMinY = Math.min(acMinY, y);
    if (!pointInDeckOutline(x, z, poly)) acOutside++;
    for (const cat of c.dims.catapults) {
      if (z >= cat.z0 - 2 && z <= cat.z0 + cat.stroke && Math.abs(x - cat.x0) < 2.2) acCat++;
    }
    const dx = x - L.ox, dz = z - L.oz;
    const s = dx * Math.sin(la) + dz * Math.cos(la);
    const perp = dx * Math.cos(la) - dz * Math.sin(la);
    if (s >= L.sStart && s <= L.sEnd && Math.abs(perp) < 13) acLand++;
    for (const e of ELEVATORS) {
      if (Math.abs(x - e.x) < e.w / 2 && Math.abs(z - e.z) < e.l / 2) acElev++;
    }
  }
  assert.ok(Math.abs(acMinY - 19.6) < 0.01, `${label} parked jet tires on deck minY=${acMinY.toFixed(4)}`);
  assert.equal(acOutside, 0, `${label} all parked jet vertices inside deck outline`);
  assert.equal(acCat, 0, `${label} parked jets clear of bow catapult tracks`);
  assert.equal(acLand, 0, `${label} parked jets clear of angled landing strip`);
  assert.equal(acElev, 0, `${label} parked jets clear of elevator outlines`);

  // Parked jets do not intersect each other (per-jet AABB disjoint)
  const perJet = Math.floor(ap.count / 12);
  assert.ok(perJet > 0 && perJet * 12 === ap.count, `${label} 12 merged jet copies`);
  const jetBoxes = [];
  for (let j = 0; j < 12; j++) {
    const bx = new THREE.Box3();
    for (let i = j * perJet; i < (j + 1) * perJet; i++) bx.expandByPoint(new THREE.Vector3().fromBufferAttribute(ap, i));
    jetBoxes.push(bx);
  }
  for (let i = 0; i < 12; i++) {
    for (let j = i + 1; j < 12; j++) {
      assert.ok(!jetBoxes[i].intersectsBox(jetBoxes[j]), `${label} parked jets ${i} and ${j} do not overlap`);
    }
  }
}

// 8. Distinct textures & materials per hull number
for (let i = 0; i < carriers.length; i++) {
  for (let j = i + 1; j < carriers.length; j++) {
    const A = carriers[i], B = carriers[j];
    assert.notEqual(A.deckTextures, B.deckTextures, 'deckTextures arrays distinct');
    assert.ok(Array.isArray(A.deckTextures) && A.deckTextures.length >= 1);
    assert.notEqual(A.deckTextures[0], B.deckTextures[0], `deck texture ${A.hullNumber} !== ${B.hullNumber}`);
    assert.notEqual(A.materials.deckMat, B.materials.deckMat, 'deck materials distinct');
    assert.notEqual(A.materials.deckMat.map, B.materials.deckMat.map, 'deck material maps distinct');
    if (A.deckTextures[0].isDataTexture) {
      assert.notEqual(A.deckTextures[0].image.data, B.deckTextures[0].image.data, 'DataTexture buffers distinct');
    }
    assert.notEqual(A.hullNumber, B.hullNumber);
  }
}

console.log('PASS: fleet-carrier smoke test (all 3 hulls constructed in Node)');
for (const c of carriers) {
  const b = c.islandBounds;
  console.log(
    `  hull ${c.hullNumber} (${c.name}): meshes=${c.stats.meshes}, triangles=${c.stats.triangles}, ` +
    `islandBounds x=[${b.min.x.toFixed(2)},${b.max.x.toFixed(2)}] z=[${b.min.z.toFixed(2)},${b.max.z.toFixed(2)}] ` +
    `y=[${b.min.y.toFixed(2)},${b.max.y.toFixed(2)}], deckTextures=${c.deckTextures.length}`
  );
}
