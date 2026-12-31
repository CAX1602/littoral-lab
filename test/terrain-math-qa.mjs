import assert from 'node:assert/strict';
import { terrainHeight, coastLineX, PLATEAUS, OFFSHORE_ISLE, terrainNormal, slopeAt, isNavigableWater, isTankLand, terrainHeightGLSL } from '../src/terrain-math.js';
import { computeWaveSpectrum, SEA_PRESETS, fastWaterHeightAt } from '../src/waves-math.js';

// 1. Plateau centers are exact flat staging grounds
for (const p of PLATEAUS) {
  assert(Math.abs(terrainHeight(p.x, p.z) - p.h) < 1e-6, `plateau ${p.name} center height mismatch`);
  assert(Math.abs(terrainHeight(p.x + 40, p.z - 30) - p.h) < 1e-6, `plateau ${p.name} inner flat area mismatch`);
}

// 2. Shoreline zero-crossing continuity: crossing coastLineX transitions land -> sea
let inlandSamples = 0, dryInland = 0;
for (let z = -900; z <= 900; z += 50) {
  const cx = coastLineX(z);
  assert(terrainHeight(cx + 120, z) < -3.0, `expected deep water east of coast at z=${z}`);
  for (let x = cx - 120; x > cx - 800; x -= 25) {
    inlandSamples++;
    if (terrainHeight(x, z) > 1.0) dryInland++;
  }
  // No sudden jumps (Lipschitz continuity along x)
  for (let x = cx - 300; x < cx + 300; x += 10) {
    const dh = Math.abs(terrainHeight(x + 10, z) - terrainHeight(x, z));
    assert(dh < 7.0, `terrain jump ${dh.toFixed(2)}m over 10m at x=${x}, z=${z}`);
  }
}
assert(dryInland / inlandSamples >= 0.97, `inland dry land fraction too low: ${dryInland}/${inlandSamples}`);

// 3. Carrier patrol loop (formation guide ellipse + all 3 wedge slots) stays in deep water and clear of island
let minWaterDepth = Infinity;
const PATROL = { cx: 1020, cz: 200, a: 330, b: 520, th0: 4.8 };
const SLOTS = [[0, 0], [-210, -430], [210, -430]];
for (let th = 0; th < Math.PI * 2; th += 0.01) {
  const gx = PATROL.cx + PATROL.a * Math.cos(th), gz = PATROL.cz + PATROL.b * Math.sin(th);
  const h = Math.atan2(-PATROL.a * Math.sin(th), PATROL.b * Math.cos(th));
  for (const [lx, lz] of SLOTS) {
    const x = gx + lx * Math.cos(h) + lz * Math.sin(h);
    const z = gz - lx * Math.sin(h) + lz * Math.cos(h);
    minWaterDepth = Math.min(minWaterDepth, -terrainHeight(x, z));
    assert(isNavigableWater(x, z), `patrol water not navigable at (${x.toFixed(1)}, ${z.toFixed(1)})`);
  }
}

// 4. Offshore island is an actual island (land peak surrounded by water)
assert(terrainHeight(OFFSHORE_ISLE.x, OFFSHORE_ISLE.z) > 15, 'offshore island peak too low');
assert(terrainHeight(OFFSHORE_ISLE.x + 230, OFFSHORE_ISLE.z) < -4, 'offshore island should be surrounded by water');

// 5. Tank land predicate & terrain normals
assert(isTankLand(PLATEAUS[0].x, PLATEAUS[0].z));
assert(isTankLand(PLATEAUS[1].x, PLATEAUS[1].z));
assert(!isTankLand(900, 300));
const n = terrainNormal(-355, -25);
assert(n.y > 0.999 && Math.abs(n.x) < 1e-6 && Math.abs(n.z) < 1e-6, 'plateau normal should be straight up');
assert(slopeAt(-355, -25) < 0.01);

// 6. GLSL mirror is well-formed and aliased to islandHeight
const glsl = terrainHeightGLSL();
assert(glsl.includes('float terrainHeight(vec2 p)'));
assert(glsl.includes('float islandHeight(vec2 p) { return terrainHeight(p); }'));
assert(glsl.includes('coastLineX(z)'));
assert(!glsl.includes('NaN') && !glsl.includes('undefined'));

// 7. Wave spectrum & water surface unaffected above deep water
const spec = computeWaveSpectrum(SEA_PRESETS.breeze);
assert(spec.hs > 0.3 && spec.waves.length === 10);
const wy = fastWaterHeightAt(660, 180, 5, spec.waves);
assert(Number.isFinite(wy) && Math.abs(wy) < 4);

console.log(`terrain-math-qa PASS: min patrol water depth=${minWaterDepth.toFixed(2)}m, island peak=${terrainHeight(OFFSHORE_ISLE.x, OFFSHORE_ISLE.z).toFixed(2)}m, blue plateau=${PLATEAUS[0].h}m, red plateau=${PLATEAUS[1].h}m`);
