import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createTankTemplate, spawnTankInstance } from '../src/fleet-tank.js';

const template = createTankTemplate();
assert.ok(template && typeof template === 'object', 'createTankTemplate returns an object');
assert.equal(typeof template.groundOffsetY, 'number');
assert.ok(Number.isFinite(template.groundOffsetY));
assert.ok(template.bodyMat && template.bodyMat.isMeshStandardMaterial);
assert.equal(template.bodyMat.vertexColors, true);

for (const key of ['length', 'hullLength', 'width', 'height', 'turretHeight', 'muzzleZ']) {
  assert.equal(typeof template.dims[key], 'number', `dims.${key} is a number`);
  assert.ok(Number.isFinite(template.dims[key]), `dims.${key} is finite`);
}

// 1. Spawn 16 blue + 20 red instances (36 total).
const blueTanks = [];
const redTanks = [];
const allTanks = [];
for (let i = 0; i < 16; i++) {
  const t = spawnTankInstance(template, 'blue');
  blueTanks.push(t);
  allTanks.push(t);
}
for (let i = 0; i < 20; i++) {
  const t = spawnTankInstance(template, 'red');
  redTanks.push(t);
  allTanks.push(t);
}
assert.equal(blueTanks.length, 16);
assert.equal(redTanks.length, 20);
assert.equal(allTanks.length, 36);

function meshList(root) {
  const list = [];
  root.traverse((o) => { if (o.isMesh) list.push(o); });
  return list;
}

function triCount(geo) {
  return geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3;
}

// 2. Mesh budget, per-instance triangle budget, geometry sharing and shadow flags.
const trisPerInstance = [];
for (const t of allTanks) {
  const meshes = meshList(t.root);
  assert.ok(meshes.length <= 4, `mesh budget exceeded: ${meshes.length}`);
  assert.equal(meshes.length, 3, 'expected 3 meshes (hull, turret, barrel)');
  assert.equal(t.bodyMeshes.length, meshes.length);
  for (const m of t.bodyMeshes) assert.ok(meshes.includes(m));

  const tris = meshes.reduce((sum, m) => sum + triCount(m.geometry), 0);
  assert.ok(tris >= 6000 && tris <= 20000, `triangles per instance out of range: ${tris}`);
  trisPerInstance.push(tris);

  const teamGeos = template.geometriesByTeam[t.team];
  assert.equal(t.hullMesh.geometry, teamGeos.hull, 'hull geometry shared with template');
  assert.equal(t.turretMesh.geometry, teamGeos.turret, 'turret geometry shared with template');
  assert.equal(t.barrelMesh.geometry, teamGeos.barrel, 'barrel geometry shared with template');
  assert.equal(t.hullMesh.geometry, t.bodyMeshes[0].geometry);

  assert.equal(t.hullMesh.parent, t.root);
  assert.equal(t.turretMesh.parent, t.turretGroup);
  assert.equal(t.barrelMesh.parent, t.barrelGroup);
  assert.equal(t.muzzleMarker.parent, t.barrelGroup);
  assert.ok(t.turretGroup.parent === t.root);

  assert.equal(t.hullMesh.castShadow, true);
  assert.equal(t.hullMesh.receiveShadow, true);
  assert.equal(t.turretMesh.castShadow, true);
  assert.equal(t.turretMesh.receiveShadow, true);
  assert.equal(t.barrelMesh.castShadow, true);

  assert.equal(Object.keys(t.root.userData).length, 0, 'root.userData clean');
  assert.equal(Object.keys(t.turretGroup.userData).length, 0, 'turretGroup.userData clean');
}
// Strict === across instances of same team, and distinct geometries between teams.
for (let i = 1; i < blueTanks.length; i++) {
  assert.ok(blueTanks[i].hullMesh.geometry === blueTanks[0].hullMesh.geometry);
  assert.ok(blueTanks[i].turretMesh.geometry === blueTanks[0].turretMesh.geometry);
  assert.ok(blueTanks[i].barrelMesh.geometry === blueTanks[0].barrelMesh.geometry);
}
for (let i = 1; i < redTanks.length; i++) {
  assert.ok(redTanks[i].hullMesh.geometry === redTanks[0].hullMesh.geometry);
  assert.ok(redTanks[i].turretMesh.geometry === redTanks[0].turretMesh.geometry);
  assert.ok(redTanks[i].barrelMesh.geometry === redTanks[0].barrelMesh.geometry);
}
for (const part of ['hull', 'turret', 'barrel']) {
  assert.ok(template.geometriesByTeam.blue[part] !== template.geometriesByTeam.red[part], `${part} geometries differ per team`);
}

// Skin / camo / recognition color presence checks (linear vertex colors).
function hasColor(geo, hex) {
  const target = new THREE.Color(hex);
  const col = geo.attributes.color;
  assert.ok(col, 'geometry has vertex color attribute');
  for (let i = 0; i < col.count; i++) {
    if (Math.abs(col.getX(i) - target.r) < 1e-4 &&
        Math.abs(col.getY(i) - target.g) < 1e-4 &&
        Math.abs(col.getZ(i) - target.b) < 1e-4) return true;
  }
  return false;
}
assert.ok(hasColor(template.geometriesByTeam.blue.hull, 0x4f6238), 'blue hull has woodland green');
assert.ok(hasColor(template.geometriesByTeam.blue.turret, 0x354429), 'blue turret has dark olive camo');
assert.ok(hasColor(template.geometriesByTeam.blue.hull, 0x5d5238), 'blue hull has brown camo');
assert.ok(hasColor(template.geometriesByTeam.blue.turret, 0x3aa8ff), 'blue turret has blue stripe');
assert.ok(hasColor(template.geometriesByTeam.blue.hull, 0x3aa8ff), 'blue hull skirts have blue stripe');
assert.ok(hasColor(template.geometriesByTeam.red.hull, 0xb59a6b), 'red hull has desert tan');
assert.ok(hasColor(template.geometriesByTeam.red.turret, 0x967c52), 'red turret has tan camo');
assert.ok(hasColor(template.geometriesByTeam.red.hull, 0x7c6544), 'red hull has brown camo');
assert.ok(hasColor(template.geometriesByTeam.red.turret, 0xff4a3d), 'red turret has red band');
assert.ok(hasColor(template.geometriesByTeam.red.hull, 0xff4a3d), 'red hull rear has red band');
assert.ok(hasColor(template.geometriesByTeam.blue.hull, 0x26282a), 'tracks use dark rubber/steel color');
assert.ok(hasColor(template.geometriesByTeam.blue.turret, 0x1d3b4a), 'gunner sight has glass lens color');

// 3. groundOffsetY equals hull geometry min-Y and overall lowest point in neutral pose.
const hullPos = template.geometriesByTeam.blue.hull.attributes.position;
let hullGeoMinY = Infinity;
for (let i = 0; i < hullPos.count; i++) hullGeoMinY = Math.min(hullGeoMinY, hullPos.getY(i));
assert.ok(Math.abs(template.groundOffsetY - hullGeoMinY) < 1e-4, `groundOffsetY ${template.groundOffsetY} vs hull minY ${hullGeoMinY}`);

function worldMinYOfMesh(mesh) {
  const pos = mesh.geometry.attributes.position;
  const v = new THREE.Vector3();
  let minY = Infinity;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
    if (v.y < minY) minY = v.y;
  }
  return minY;
}

const neutralProbe = spawnTankInstance(template, 'blue');
neutralProbe.root.position.set(0, 0, 0);
neutralProbe.root.rotation.set(0, 0, 0);
neutralProbe.turretGroup.rotation.set(0, 0, 0);
neutralProbe.barrelGroup.rotation.set(0, 0, 0);
neutralProbe.root.updateMatrixWorld(true);
const neutralHullMinY = worldMinYOfMesh(neutralProbe.hullMesh);
const neutralTurretMinY = worldMinYOfMesh(neutralProbe.turretMesh);
const neutralBarrelMinY = worldMinYOfMesh(neutralProbe.barrelMesh);
const neutralOverallMinY = Math.min(neutralHullMinY, neutralTurretMinY, neutralBarrelMinY);
assert.ok(Math.abs(neutralOverallMinY - template.groundOffsetY) < 1e-4, `overall neutral minY ${neutralOverallMinY} == groundOffsetY`);
assert.ok(neutralTurretMinY > template.groundOffsetY + 0.5, 'turret stays well above track bottom');
assert.ok(neutralBarrelMinY > template.groundOffsetY + 0.5, 'barrel stays well above track bottom');

// 4. Attribute validity: no NaN/Infinity in position/normal/color, normals length > 0.5.
for (const team of ['blue', 'red']) {
  for (const part of ['hull', 'turret', 'barrel']) {
    const geo = template.geometriesByTeam[team][part];
    for (const attrName of ['position', 'normal', 'color']) {
      const attr = geo.attributes[attrName];
      assert.ok(attr, `${team}.${part} has ${attrName}`);
      const arr = attr.array;
      for (let i = 0; i < arr.length; i++) {
        assert.ok(Number.isFinite(arr[i]), `NaN/Inf in ${team}.${part}.${attrName}[${i}]`);
      }
    }
    const nor = geo.attributes.normal;
    for (let i = 0; i < nor.count; i++) {
      const len = Math.hypot(nor.getX(i), nor.getY(i), nor.getZ(i));
      assert.ok(Number.isFinite(len) && len > 0.5, `zero/bad normal in ${team}.${part} at ${i}: ${len}`);
    }
  }
}

// 5. Independent articulation + pitch sign & muzzle elevation.
const t0 = allTanks[0];
const t1 = allTanks[1];
t0.root.position.set(5, 2, -3);
t0.root.rotation.y = 0.35;
t1.root.position.set(-4, 0, 8);
t0.root.updateMatrixWorld(true);
t1.root.updateMatrixWorld(true);

const t0QuatBefore = t0.turretGroup.getWorldQuaternion(new THREE.Quaternion());
const t1QuatBefore = t1.turretGroup.getWorldQuaternion(new THREE.Quaternion());

t0.turretGroup.rotation.y = 0.8;
t0.root.updateMatrixWorld(true);
t1.root.updateMatrixWorld(true);

const t0QuatAfter = t0.turretGroup.getWorldQuaternion(new THREE.Quaternion());
const t1QuatAfter = t1.turretGroup.getWorldQuaternion(new THREE.Quaternion());
assert.ok(t0QuatAfter.angleTo(t0QuatBefore) > 0.5, 'tank0 turret world quaternion changed');
assert.ok(t1QuatAfter.angleTo(t1QuatBefore) < 1e-7, 'tank1 turret world quaternion did not change');

// Neutral muzzle height reference (yaw 0 on barrelGroup), then negative rotation.x raises muzzle.
t0.turretGroup.rotation.y = 0;
t0.barrelGroup.rotation.x = 0;
t0.root.updateMatrixWorld(true);
const muzzleFlatY = t0.muzzleMarker.getWorldPosition(new THREE.Vector3()).y;
assert.equal(t0.barrelGroup.userData.pitchSign, -1);

t0.barrelGroup.rotation.x = -0.2;
t0.root.updateMatrixWorld(true);
const muzzleElevY = t0.muzzleMarker.getWorldPosition(new THREE.Vector3()).y;
assert.ok(muzzleElevY > muzzleFlatY, 'rotation.x = -0.2 raises muzzle relative to neutral');

t0.barrelGroup.rotation.x = -0.25;
t0.root.updateMatrixWorld(true);
const muzzleWorld = t0.muzzleMarker.getWorldPosition(new THREE.Vector3());
const turretWorld = t0.turretGroup.getWorldPosition(new THREE.Vector3());
const barrelPivotWorld = t0.barrelGroup.getWorldPosition(new THREE.Vector3());
const barrelQuat = t0.barrelGroup.getWorldQuaternion(new THREE.Quaternion());
const barrelDirWorld = new THREE.Vector3(0, 0, 1).applyQuaternion(barrelQuat);
const barrelHorizDir = new THREE.Vector3(barrelDirWorld.x, 0, barrelDirWorld.z).normalize();
const toMuzzleHoriz = new THREE.Vector3(muzzleWorld.x - turretWorld.x, 0, muzzleWorld.z - turretWorld.z);
const forwardAlongBarrel = toMuzzleHoriz.dot(barrelHorizDir);

assert.ok(forwardAlongBarrel > 4.5, `muzzle horizontal forward along barrel ${forwardAlongBarrel} > 4.5`);
assert.ok(toMuzzleHoriz.length() > 4.5, `muzzle horizontal distance from turret ${toMuzzleHoriz.length()} > 4.5`);
assert.ok(muzzleWorld.y - barrelPivotWorld.y > Math.sin(0.25) * 4.0,
  `muzzle elevation gain ${muzzleWorld.y - barrelPivotWorld.y} > ${Math.sin(0.25) * 4.0}`);

// Muzzle marker sits at exact muzzle tip of barrel geometry.
const barrelGeo = template.geometriesByTeam.blue.barrel;
barrelGeo.computeBoundingBox();
assert.ok(Math.abs(t0.muzzleMarker.position.z - barrelGeo.boundingBox.max.z) < 1e-3, 'muzzleMarker at exact muzzle tip Z');
assert.ok(Math.abs(barrelGeo.boundingBox.min.z) < 1e-3 || barrelGeo.boundingBox.min.z > -1, 'barrel geometry local around trunnion');

// Reset t0 pose to neutral and identity root transform.
t0.root.position.set(0, 0, 0);
t0.root.rotation.set(0, 0, 0);
t0.turretGroup.rotation.set(0, 0, 0);
t0.barrelGroup.rotation.set(0, 0, 0);
t0.root.updateMatrixWorld(true);

// 6. setDestroyed only affects that instance's material color.
const colorsBefore = allTanks.map((t) => t.bodyMeshes[0].material.color.getHex());
assert.ok(colorsBefore.every((c) => c === 0xffffff));
const victim = allTanks[7];
victim.setDestroyed(true);
assert.equal(victim.bodyMeshes[0].material.color.getHex(), 0x3a3530);
assert.ok(victim.bodyMeshes.every((m) => m.material === victim.bodyMeshes[0].material), 'one shared material per tank');
for (let i = 0; i < allTanks.length; i++) {
  if (allTanks[i] !== victim) {
    assert.equal(allTanks[i].bodyMeshes[0].material.color.getHex(), colorsBefore[i], `tank ${i} material color untouched`);
    assert.notEqual(allTanks[i].bodyMeshes[0].material, victim.bodyMeshes[0].material);
  } else {
    assert.equal(allTanks[i].bodyMeshes[0].material.color.getHex(), 0x3a3530);
  }
}
victim.setDestroyed(false);
assert.equal(victim.bodyMeshes[0].material.color.getHex(), 0xffffff);
for (let i = 0; i < allTanks.length; i++) {
  assert.equal(allTanks[i].bodyMeshes[0].material.color.getHex(), 0xffffff);
}

// 7. groundOffsetY terrain placement sanity: root.y = -groundOffsetY -> hull lowest vertex at world y = 0.
for (const t of [allTanks[0], allTanks[20]]) {
  const x = 17.25, z = -9.5;
  t.root.rotation.set(0, 0, 0);
  t.root.position.set(x, -t.groundOffsetY, z);
  t.root.updateMatrixWorld(true);
  const minWorldY = worldMinYOfMesh(t.hullMesh);
  assert.ok(Math.abs(minWorldY - 0) <= 1e-3, `track contact world minY ${minWorldY} != 0`);
}

console.log('PASS fleet-tank smoke test');
console.log(`  Instances: ${blueTanks.length} blue + ${redTanks.length} red = ${allTanks.length}`);
console.log(`  Meshes per tank: 3 (hull, turret, barrel), 1 shared-per-tank body material`);
console.log(`  Triangles per tank: ${trisPerInstance[0]} (range ${Math.min(...trisPerInstance)}-${Math.max(...trisPerInstance)})`);
const tg = template.geometriesByTeam.blue;
console.log(`  Tri breakdown (blue): hull ${triCount(tg.hull)}, turret ${triCount(tg.turret)}, barrel ${triCount(tg.barrel)}`);
console.log(`  groundOffsetY: ${template.groundOffsetY.toFixed(6)} (track bottom rests at y=0 when root.y = -groundOffsetY)`);
console.log(`  dims: ${JSON.stringify(template.dims)}`);
console.log(`  Articulation: pitchSign=-1 verified (rotation.x=-0.25 -> dy=${(muzzleWorld.y - barrelPivotWorld.y).toFixed(3)}m, forward=${forwardAlongBarrel.toFixed(3)}m)`);
