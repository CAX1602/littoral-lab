export const GRAVITY = 9.81;
export const NUM_WAVES = 10;
export const MAX_RIPPLES = 16;

import { terrainHeight, terrainHeightGLSL } from './terrain-math.js';
export const ISLAND = { x: 1950, z: 260 };
export const islandHeight = terrainHeight;
export function islandHeightGLSL() { return terrainHeightGLSL(); }

const WAVELENGTH_MULT = [1.0, 0.78, 0.61, 0.48, 0.38, 0.3, 0.24, 0.19, 0.15, 0.11];
const AMP_WEIGHT = [0.85, 0.78, 0.68, 0.58, 0.5, 0.43, 0.36, 0.3, 0.25, 0.2];
const ANGLE_SPREAD = [-0.06, 0.2, -0.32, 0.46, -0.68, 0.82, -1.05, 1.24, -1.48, 1.72];
const PHASE_SEED = [0.3, 2.1, 4.7, 1.2, 5.4, 3.3, 0.8, 4.1, 2.6, 5.9];

export const SEA_PRESETS = {
  mirror: { label: '镜面微澜', windSpeed: 2.0, waveScale: 0.012, waveLength: 26, windDir: 35, spread: 0.35, steepness: 0.35, foam: 0.15, rain: false, lightEnv: 'noon', waterStyle: 'lagoon' },
  breeze: { label: '夏日碧海', windSpeed: 8.0, waveScale: 0.14, waveLength: 36, windDir: 55, spread: 0.28, steepness: 0.62, foam: 0.7, rain: false, lightEnv: 'noon', waterStyle: 'azure' },
  swell: { label: '劲风涌浪', windSpeed: 16.0, waveScale: 0.30, waveLength: 52, windDir: 80, spread: 0.18, steepness: 0.52, foam: 1.05, rain: false, lightEnv: 'dusk', waterStyle: 'deep' },
  storm: { label: '风暴狂澜', windSpeed: 27.0, waveScale: 0.90, waveLength: 58, windDir: 110, spread: 0.78, steepness: 0.5, foam: 1.4, rain: true, lightEnv: 'storm', waterStyle: 'stormy' }
};

export function computeWaveSpectrum(state) {
  const waves = [];
  const windRad = (state.windDir * Math.PI) / 180;
  const baseScale = (state.waveLength / 22) * state.waveScale * 0.85;
  for (let i = 0; i < NUM_WAVES; i++) {
    const lambda = state.waveLength * WAVELENGTH_MULT[i];
    const k = (Math.PI * 2) / lambda;
    const omega = Math.sqrt(GRAVITY * k); // deep-water dispersion ω² = g k
    const angle = windRad + ANGLE_SPREAD[i] * state.spread;
    const a = baseScale * AMP_WEIGHT[i];
    const q = state.steepness * 2.4 * Math.sqrt(lambda / state.waveLength);
    waves.push({
      dx: Math.cos(angle),
      dz: Math.sin(angle),
      k,
      omega,
      a,
      q,
      phase: PHASE_SEED[i],
      wavelength: lambda,
      period: (Math.PI * 2) / omega,
      speed: omega / k
    });
  }

  // Enforce global non-self-intersection bound Σ k·Q·A ≤ 0.90
  let steepSum = waves.reduce((acc, w) => acc + w.k * w.q * w.a, 0);
  if (steepSum > 0.9) {
    const factor = 0.9 / steepSum;
    for (const w of waves) w.q *= factor;
    steepSum = 0.9;
  }

  const variance = waves.reduce((acc, w) => acc + (w.a * w.a) / 2, 0);
  const hsSigma = 4 * Math.sqrt(variance);

  return {
    waves,
    steepnessSum: steepSum,
    hs: hsSigma,
    seaLevel: classifySeaState(hsSigma),
    dominantPeriod: (Math.PI * 2) / waves[0].omega,
    dominantSpeed: waves[0].speed,
    dominantWavelength: state.waveLength
  };
}

export function classifySeaState(hs) {
  if (hs < 0.005) return { code: 0, name: '无浪 · 海面如镜' };
  if (hs < 0.1) return { code: 1, name: '微浪' };
  if (hs < 0.5) return { code: 2, name: '小浪' };
  if (hs < 1.25) return { code: 3, name: '轻浪' };
  if (hs < 2.5) return { code: 4, name: '中浪' };
  if (hs < 4.0) return { code: 5, name: '大浪' };
  if (hs < 6.0) return { code: 6, name: '巨浪' };
  if (hs < 9.0) return { code: 7, name: '狂浪' };
  if (hs < 14.0) return { code: 8, name: '狂涛' };
  return { code: 9, name: '怒涛' };
}

function shoreWaveDamping(x, z) {
  const depth = -islandHeight(x, z);
  const t = Math.max(0, Math.min(1, (depth - 0.2) / 5.0));
  return t * t * (3 - 2 * t);
}

export function gerstnerOffset(x, z, time, waves, damping = true) {
  let ox = 0, oy = 0, oz = 0;
  for (const w of waves) {
    const phi = w.k * (w.dx * x + w.dz * z) - w.omega * time + w.phase;
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    ox += w.dx * w.q * w.a * c;
    oz += w.dz * w.q * w.a * c;
    oy += w.a * s;
  }
  const damp = damping ? shoreWaveDamping(x, z) : 1;
  return { ox: ox * damp, oy: oy * damp, oz: oz * damp };
}

export function rippleHeightAt(x, z, time, ripples) {
  let h = 0;
  for (const r of ripples) {
    const age = time - r.t0;
    if (age < 0 || age > 6.5) continue;
    const dist = Math.hypot(x - r.x, z - r.z);
    const front = 3.4 * age;
    const u = dist - front;
    const width = 1.7 + 0.55 * age;
    const env = Math.exp(-(u * u) / (2 * width * width)) * Math.exp(-age * 0.62) / (1 + 0.09 * dist);
    h += r.strength * env * Math.sin(2.35 * u) * shoreWaveDamping(x, z);
  }
  return h;
}

export function solitaryHeightAt(x, z, time, swell) {
  if (!swell || !swell.active) return 0;
  const age = time - swell.t0;
  if (age < -1 || age > 30) return 0;
  const dx = x - swell.x, dz = z - swell.z;
  const along = dx * swell.dx + dz * swell.dz - swell.speed * age;
  const across = -dx * swell.dz + dz * swell.dx;
  const width = 11 + 0.08 * Math.max(0, along);
  const ch = Math.cosh(Math.max(-12, Math.min(12, along / width)));
  const pulse = 1 / (ch * ch);
  const lateral = Math.exp(-(across * across) / (2 * 95 * 95));
  return swell.strength * pulse * lateral * shoreWaveDamping(x, z);
}

export function waterHeightAt(x, z, time, spectrum, env = {}) {
  const { waves } = spectrum;
  // Newton iteration to invert horizontal Gerstner displacement p + H(p) = target
  let px = x, pz = z;
  for (let iter = 0; iter < 8; iter++) {
    const off = gerstnerOffset(px, pz, time, waves);
    const fx = px + off.ox - x;
    const fz = pz + off.oz - z;
    if (Math.hypot(fx, fz) < 1e-7) break;
    // Numerical Jacobian 2x2 (exact enough & stable)
    const eps = 0.02;
    const ox1 = gerstnerOffset(px + eps, pz, time, waves), oz1 = gerstnerOffset(px - eps, pz, time, waves);
    const ox2 = gerstnerOffset(px, pz + eps, time, waves), oz2 = gerstnerOffset(px, pz - eps, time, waves);
    const j11 = 1 + (ox1.ox - oz1.ox) / (2 * eps);
    const j12 = (ox2.ox - oz2.ox) / (2 * eps);
    const j21 = (ox1.oz - oz1.oz) / (2 * eps);
    const j22 = 1 + (ox2.oz - oz2.oz) / (2 * eps);
    const det = j11 * j22 - j12 * j21;
    if (Math.abs(det) < 1e-8) break;
    const dx = (j22 * fx - j12 * fz) / det;
    const dz = (-j21 * fx + j11 * fz) / det;
    px -= dx;
    pz -= dz;
  }
  const off = gerstnerOffset(px, pz, time, waves);
  const extra =
    (env.ripples ? rippleHeightAt(px, pz, time, env.ripples) : 0) +
    (env.swell ? solitaryHeightAt(px, pz, time, env.swell) : 0);
  const residual = Math.hypot(px + off.ox - x, pz + off.oz - z);
  return {
    y: off.oy + extra,
    baseOffsetX: px - x,
    baseOffsetZ: pz - z,
    residual,
    paramX: px,
    paramZ: pz
  };
}

// Fast water height for wakes & multi-point ship motion (fixed 4 Newton steps, no object allocations)
export function fastWaterHeightAt(x, z, time, waves) {
  let px = x, pz = z;
  for (let it = 0; it < 4; it++) {
    let ox = 0, oz = 0;
    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      const phi = w.k * (w.dx * px + w.dz * pz) - w.omega * time + w.phase;
      const qac = w.q * w.a * Math.cos(phi);
      ox += w.dx * qac;
      oz += w.dz * qac;
    }
    const damp = shoreWaveDamping(px, pz);
    const fx = px + ox * damp - x, fz = pz + oz * damp - z;
    if (fx * fx + fz * fz < 1e-10) break;
    const eps = 0.05;
    let ox1 = 0, oz1 = 0, ox2 = 0, oz2 = 0, ozm1 = 0, ozm2 = 0, oxm1 = 0, oxm2 = 0;
    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      const base = w.k * (w.dx * px + w.dz * pz) - w.omega * time + w.phase;
      const c1 = w.q * w.a * Math.cos(base + w.k * w.dx * eps);
      const cm1 = w.q * w.a * Math.cos(base - w.k * w.dx * eps);
      const c2 = w.q * w.a * Math.cos(base + w.k * w.dz * eps);
      const cm2 = w.q * w.a * Math.cos(base - w.k * w.dz * eps);
      ox1 += w.dx * c1; oxm1 += w.dx * cm1;
      oz1 += w.dz * c1; ozm1 += w.dz * cm1;
      ox2 += w.dx * c2; oxm2 += w.dx * cm2;
      oz2 += w.dz * c2; ozm2 += w.dz * cm2;
    }
    const d = shoreWaveDamping(px, pz);
    const j11 = 1 + (ox1 - oxm1) / (2 * eps) * d;
    const j12 = (ox2 - oxm2) / (2 * eps) * d;
    const j21 = (oz1 - ozm1) / (2 * eps) * d;
    const j22 = 1 + (oz2 - ozm2) / (2 * eps) * d;
    const det = j11 * j22 - j12 * j21;
    if (Math.abs(det) < 1e-6) break;
    px -= (j22 * fx - j12 * fz) / det;
    pz -= (-j21 * fx + j11 * fz) / det;
  }
  let oy = 0;
  for (let i = 0; i < waves.length; i++) {
    const w = waves[i];
    oy += w.a * Math.sin(w.k * (w.dx * px + w.dz * pz) - w.omega * time + w.phase);
  }
  return oy * shoreWaveDamping(px, pz);
}
