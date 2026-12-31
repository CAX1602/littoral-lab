import * as THREE from 'three';
import { NUM_WAVES, MAX_RIPPLES, islandHeightGLSL } from './waves-math.js';

const SKY_COMMON_GLSL = `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyTop;
uniform vec3 uSkyHorizon;
uniform float uCloudCover;
uniform float uStarAlpha;
uniform float uTime;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbmCloud(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

vec3 skyColorForDir(vec3 dir) {
  float y = dir.y;
  float t = pow(clamp(y, 0.0, 1.0), 0.55);
  vec3 col = mix(uSkyHorizon, uSkyTop, t);
  if (y < 0.0) {
    col = mix(uSkyHorizon, uSkyHorizon * 0.65, clamp(-y * 4.0, 0.0, 1.0));
  }
  float sunDot = max(0.0, dot(normalize(dir), normalize(uSunDir)));
  col += uSunColor * (0.38 * pow(sunDot, 24.0) + 1.4 * pow(sunDot, 180.0));
  float disc = smoothstep(0.99935, 0.99975, sunDot);
  col += uSunColor * disc * 5.0;

  if (y > 0.03) {
    vec2 cp = (dir.xz / (y + 0.18)) * 1.4 + vec2(uTime * 0.008, uTime * 0.003);
    float c = fbmCloud(cp);
    float cloudMask = smoothstep(1.0 - uCloudCover * 0.85, 1.12 - uCloudCover * 0.85, c) * smoothstep(0.03, 0.2, y);
    float lightSide = clamp(0.65 + 0.5 * (c - 0.4) + 0.35 * pow(sunDot, 4.0), 0.2, 1.4);
    vec3 cloudCol = mix(vec3(0.95, 0.96, 0.98) * uSkyHorizon * 1.15, uSkyHorizon * 0.55, uCloudCover * 0.75) * lightSide;
    col = mix(col, cloudCol, cloudMask * 0.62);

    if (uStarAlpha > 0.01) {
      vec2 sp = floor((dir.xz / (y + 0.4)) * 380.0);
      float h = hash21(sp);
      float star = step(0.9955, h) * (0.55 + 0.45 * sin(uTime * 2.2 + h * 90.0));
      col += vec3(0.85, 0.92, 1.0) * star * uStarAlpha * (1.0 - cloudMask) * smoothstep(0.05, 0.35, y);
    }
  }
  return col;
}
`;

const WATER_COMMON_GLSL = `
uniform float uTime;
uniform vec2 uWaveDir[${NUM_WAVES}];
uniform vec4 uWaveData[${NUM_WAVES}]; // k, omega, A, Q
uniform float uWavePhase[${NUM_WAVES}];
uniform vec4 uRipples[${MAX_RIPPLES}]; // x, z, t0, strength
uniform vec4 uSwell; // x, z, t0, strength
uniform vec4 uSwellVec; // dirX, dirZ, speed, active

${islandHeightGLSL()}

float shoreDamp(vec2 p) {
  float depth = -islandHeight(p);
  return smoothstep(0.2, 5.2, depth);
}

float rippleBase(vec2 p) {
  float h = 0.0;
  for (int i = 0; i < ${MAX_RIPPLES}; i++) {
    vec4 r = uRipples[i];
    float age = uTime - r.z;
    if (r.w != 0.0 && age >= 0.0 && age < 6.5) {
      float dist = length(p - r.xy);
      float front = 3.4 * age;
      float u = dist - front;
      float width = 1.7 + 0.55 * age;
      float env = exp(-(u * u) / (2.0 * width * width)) * exp(-age * 0.62) / (1.0 + 0.09 * dist);
      h += r.w * env * sin(2.35 * u);
    }
  }
  return h;
}

float swellBase(vec2 p) {
  if (uSwellVec.w < 0.5) return 0.0;
  float age = uTime - uSwell.z;
  if (age < -1.0 || age > 30.0) return 0.0;
  vec2 d = p - uSwell.xy;
  vec2 dir = uSwellVec.xy;
  float along = dot(d, dir) - uSwellVec.z * age;
  float across = -d.x * dir.y + d.y * dir.x;
  float width = 11.0 + 0.08 * max(0.0, along);
  float ch = cosh(clamp(along / width, -12.0, 12.0));
  float pulse = 1.0 / (ch * ch);
  float lateral = exp(-(across * across) / (2.0 * 95.0 * 95.0));
  return uSwell.w * pulse * lateral;
}

vec3 displaceParam(vec2 p) {
  float ox = 0.0, oy = 0.0, oz = 0.0;
  for (int i = 0; i < ${NUM_WAVES}; i++) {
    vec2 d = uWaveDir[i];
    vec4 w = uWaveData[i];
    float phi = w.x * dot(d, p) - w.y * uTime + uWavePhase[i];
    ox += d.x * w.w * w.z * cos(phi);
    oz += d.y * w.w * w.z * cos(phi);
    oy += w.z * sin(phi);
  }
  float damp = shoreDamp(p);
  float extra = rippleBase(p) + swellBase(p);
  return vec3(p.x + ox * damp, (oy + extra) * damp, p.y + oz * damp);
}
`;

export const WATER_VERTEX_SHADER = `
${WATER_COMMON_GLSL}

uniform vec2 uCenter;
varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vJacobian;
varying float vDepth;

void main() {
  vec2 p = position.xz + uCenter;
  vec3 P = displaceParam(p);
  float eps = 0.22;
  vec3 Px = displaceParam(p + vec2(eps, 0.0));
  vec3 Pz = displaceParam(p + vec2(0.0, eps));
  vec3 tx = (Px - P) / eps;
  vec3 tz = (Pz - P) / eps;
  vec3 n = normalize(cross(tz, tx));
  float jac = tx.x * tz.z - tx.z * tz.x;

  vWorldPos = P;
  vNormal = n;
  vJacobian = jac;
  vDepth = -islandHeight(P.xz);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(P, 1.0);
}
`;

export const WATER_FRAGMENT_SHADER = `
${SKY_COMMON_GLSL}

uniform vec3 uCamPos;
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
uniform vec3 uScatterColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform float uFoamStrength;
uniform float uDetailStrength;
uniform float uBioGlow;
uniform float uRain;
uniform float uSunGlint;
uniform sampler2D uNormalMap;
uniform sampler2D uFoamTex;
uniform vec3 uAmbientColor;
uniform float uUnderwater;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying float vJacobian;
varying float vDepth;

void main() {
  vec3 V = normalize(uCamPos - vWorldPos);
  float dist = length(uCamPos - vWorldPos);
  vec3 N = normalize(vNormal);
  if (uUnderwater > 0.5) {
    // Underwater looking up: luminous wave ceiling with slope contrast, caustics & Snell window
    vec3 Nu = normalize(vNormal);
    if (Nu.y < 0.0) Nu = -Nu;
    float slopeLit = pow(max(0.0, dot(Nu, normalize(vec3(uSunDir.x, 1.4, uSunDir.z)))), 3.0);
    float caustic1 = vnoise(vWorldPos.xz * 0.55 + Nu.xz * 4.0 + vec2(uTime * 0.5, -uTime * 0.3));
    float caustic2 = vnoise(vWorldPos.xz * 1.15 - Nu.xz * 5.0 + vec2(-uTime * 0.35, uTime * 0.45));
    float caustic = pow(max(0.0, caustic1 * caustic2 * 3.2), 2.2);
    float upView = clamp(V.y * 1.4, 0.0, 1.0);
    vec3 under = mix(uDeepColor * 1.4, uShallowColor * 1.8, 0.25 + 0.65 * slopeLit) * (0.65 + 0.75 * upView);
    under += (uShallowColor * 1.6 + vec3(0.25, 0.35, 0.38)) * caustic * (0.4 + 0.6 * slopeLit);
    float snellDisc = pow(max(0.0, dot(normalize(vec3(V.x, max(0.0, V.y), V.z)), vec3(0.0, 1.0, 0.0))), 14.0);
    under += skyColorForDir(vec3(0.0, 1.0, 0.0)) * snellDisc * 0.55;
    float fogU = 1.0 - exp(-dist * 0.03);
    under = mix(under, uDeepColor * 0.45, fogU * 0.8);
    gl_FragColor = vec4(under, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }

  float detailFade = exp(-dist * 0.0045);
  vec2 uv1 = vWorldPos.xz * 0.085 + vec2(uTime * 0.028, uTime * 0.019);
  vec2 uv2 = vWorldPos.xz * 0.23 + vec2(-uTime * 0.031, uTime * 0.024);
  vec3 n1 = texture2D(uNormalMap, uv1).xyz * 2.0 - 1.0;
  vec3 n2 = texture2D(uNormalMap, uv2).xyz * 2.0 - 1.0;
  float micro = (0.14 + uDetailStrength * 0.35) * (0.35 + 0.65 * detailFade) + uRain * 0.1;
  N = normalize(N + vec3(n1.x + n2.x * 0.55, 0.0, n1.y + n2.y * 0.55) * micro);

  float fn1 = texture2D(uFoamTex, vWorldPos.xz * 0.38 + vec2(uTime * 0.025, -uTime * 0.016)).r;
  float fn2 = texture2D(uFoamTex, vWorldPos.xz * 0.95 + vec2(-uTime * 0.02, uTime * 0.03)).r;
  float foamNoise = fn1 * 0.58 + fn2 * 0.42;

  // Jacobian compression whitecaps calibrated from real J distribution (threshold ~0.78)
  float crest = clamp((0.78 - vJacobian) / 0.16, 0.0, 1.2);
  float crestFoamRaw = crest * uFoamStrength;
  float crestFoam = smoothstep(0.28, 0.78, crestFoamRaw * (0.35 + 0.95 * foamNoise));

  // Shore surf bands broken into irregular lace
  float depth = max(0.0, vDepth);
  float shoreBand = smoothstep(3.4, 0.25, depth);
  float surge = 0.5 + 0.5 * sin(depth * 3.4 - uTime * 2.4 + foamNoise * 3.0);
  float shoreFoam = shoreBand * (0.22 + 0.78 * surge) * min(1.5, uFoamStrength) * smoothstep(0.46, 0.82, foamNoise * 0.85 + shoreBand * 0.2);
  float waterline = smoothstep(0.38, 0.03, depth) * smoothstep(0.42, 0.8, foamNoise) * 0.7;

  float foam = clamp(max(max(crestFoam, shoreFoam), waterline * 0.85), 0.0, 1.0);
  foam += uRain * smoothstep(0.72, 0.95, foamNoise) * 0.35 * detailFade;
  foam = clamp(foam, 0.0, 1.0);

  // Optical depth absorption + slope-based wave shading so rolling waves read as 3D forms
  float deepMix = 1.0 - exp(-depth * 0.14);
  vec3 waterBody = mix(uShallowColor, uDeepColor, deepMix) * uAmbientColor;
  vec3 sandCol = vec3(0.52, 0.50, 0.36) * uAmbientColor;
  waterBody = mix(sandCol, waterBody, smoothstep(0.0, 2.3, depth));
  float sunSlope = max(0.0, dot(N, normalize(vec3(uSunDir.x * 0.75, 0.85, uSunDir.z * 0.75))));
  waterBody *= (0.55 + 0.65 * sunSlope);

  // Subsurface emerald glow through wave backs (scaled by ambient light so night stays dark)
  float backLit = pow(max(0.0, dot(V, -normalize(vec3(uSunDir.x, 0.25, uSunDir.z)))), 3.0);
  float crestGlow = clamp(vWorldPos.y * 0.35 + 0.35, 0.0, 1.0);
  waterBody += uScatterColor * uAmbientColor * (backLit * 0.45 + 0.06) * crestGlow;

  // Fresnel sky reflection (softer horizon-zenith contrast, no wide halo blowout)
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 R = reflect(-V, N);
  R.y = abs(R.y) + 0.01;
  vec3 Rn = normalize(R);
  float rt = pow(clamp(Rn.y, 0.0, 1.0), 0.48);
  vec3 skyRef = mix(uSkyHorizon * 0.82, uSkyTop * 1.05, rt) * uAmbientColor;
  float rSun = max(0.0, dot(Rn, normalize(uSunDir)));
  skyRef += uSunColor * (0.06 * pow(rSun, 24.0) + 0.85 * pow(rSun, 220.0));
  vec3 color = mix(waterBody, skyRef, clamp(fresnel * 0.88, 0.0, 0.92));

  // Sun specular glints broken into sparkles by high-frequency chop normals
  vec3 n3 = texture2D(uNormalMap, vWorldPos.xz * 1.45 + vec2(uTime * 0.11, -uTime * 0.07)).xyz * 2.0 - 1.0;
  vec3 n4 = texture2D(uNormalMap, vWorldPos.xz * 2.9 + vec2(-uTime * 0.09, uTime * 0.13)).xyz * 2.0 - 1.0;
  vec3 Ns = normalize(N + vec3(n3.x + n4.x * 0.75, 0.0, n3.y + n4.y * 0.75) * (0.85 + uRain * 0.25) * (0.35 + 0.65 * detailFade));
  vec3 H = normalize(uSunDir + V);
  float nh = max(0.0, dot(Ns, H));
  float spec = pow(nh, 600.0) * 0.45 + pow(nh, 1800.0) * 0.95;
  color += uSunColor * spec * uSunGlint * (1.0 - foam * 0.85);

  // Foam lighting follows ambient sky rather than raw sun glare
  vec3 foamCol = vec3(0.92, 0.95, 0.97) * (uSkyHorizon * 0.52 + uSkyTop * 0.22);
  color = mix(color, foamCol, foam * 0.94);

  // Bioluminescent night plankton glow strictly on compressed crests & foam lace
  float bioMask = smoothstep(0.2, 0.75, crest * max(0.5, uFoamStrength)) * smoothstep(0.35, 0.8, foamNoise);
  color += vec3(0.04, 0.68, 1.0) * uBioGlow * bioMask * 2.4;

  float fog = 1.0 - exp(-dist * uFogDensity);
  float horizonFog = smoothstep(850.0, 3400.0, dist);
  fog = max(fog, horizonFog * 0.96);
  color = mix(color, uFogColor, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const SKY_VERTEX_SHADER = `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 pos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_Position = pos.xyww;
}
`;

export const SKY_FRAGMENT_SHADER = `
${SKY_COMMON_GLSL}
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec3 col = skyColorForDir(d);
  // Distance horizon haze band for smooth merge with sea fog
  float haze = exp(-abs(d.y) * 28.0);
  col = mix(col, uSkyHorizon, haze * 0.35);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export function createWaterNormalTexture() {
  const S = 256;
  const heights = new Float32Array(S * S);
  const grid = new Float32Array(S * S);
  let seed = 1234567;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < S * S; i++) grid[i] = rand();

  const sample = (x, y) => grid[((y % S + S) % S) * S + ((x % S + S) % S)];
  const smoothNoise = (x, y, freq) => {
    const px = (x / S) * freq, py = (y / S) * freq;
    const ix = Math.floor(px), iy = Math.floor(py);
    const fx = px - ix, fy = py - iy;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const s = freq;
    const a = sample(ix % s, iy % s), b = sample((ix + 1) % s, iy % s);
    const c = sample(ix % s, (iy + 1) % s), d = sample((ix + 1) % s, (iy + 1) % s);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  };

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      heights[y * S + x] =
        0.5 * smoothNoise(x, y, 8) + 0.25 * smoothNoise(x, y, 16) + 0.15 * smoothNoise(x, y, 32) + 0.1 * smoothNoise(x, y, 64);
    }
  }

  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const hl = heights[y * S + ((x - 1 + S) % S)], hr = heights[y * S + ((x + 1) % S)];
      const hd = heights[((y - 1 + S) % S) * S + x], hu = heights[((y + 1) % S) * S + x];
      const nx = (hl - hr) * 22.0, ny = (hd - hu) * 22.0, nz = 1.0;
      const len = Math.hypot(nx, ny, nz);
      const o = (y * S + x) * 4;
      data[o] = Math.round(((nx / len) * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round(((ny / len) * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round(((nz / len) * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export function createFoamNoiseTexture() {
  const S = 256;
  const rand = (() => {
    let s = 424242;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  })();
  const base = new Float32Array(32 * 32);
  for (let i = 0; i < base.length; i++) base[i] = rand();
  const sampleB = (x, y) => base[((y % 32 + 32) % 32) * 32 + ((x % 32 + 32) % 32)];
  const noise = (x, y, freq) => {
    const px = (x / S) * freq, py = (y / S) * freq;
    const ix = Math.floor(px), iy = Math.floor(py);
    const fx = px - ix, fy = py - iy;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = sampleB(ix % freq, iy % freq), b = sampleB((ix + 1) % freq, iy % freq);
    const c = sampleB(ix % freq, (iy + 1) % freq), d = sampleB((ix + 1) % freq, (iy + 1) % freq);
    return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
  };
  const data = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      // Voronoi-like bubbly bright web via multi-scale threshold
      const v = 0.55 * noise(x, y, 16) + 0.3 * noise(x, y, 32) + 0.15 * noise(x, y, 8);
      const b = Math.max(0, Math.min(255, Math.round(v * 255)));
      const o = (y * S + x) * 4;
      data[o] = b; data[o + 1] = b; data[o + 2] = b; data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export function buildRadialOceanGeometry(rings = 240, segments = 200, maxRadius = 3600) {
  const positions = [];
  const indices = [];
  positions.push(0, 0, 0);
  const linA = 150, cubB = maxRadius - linA;
  for (let r = 1; r <= rings; r++) {
    const u = r / rings;
    const rad = linA * u + cubB * Math.pow(u, 3.2);
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      positions.push(Math.cos(a) * rad, 0, Math.sin(a) * rad);
    }
  }
  // Inner fan
  for (let s = 0; s < segments; s++) {
    const a = 1 + s;
    const b = 1 + ((s + 1) % segments);
    indices.push(0, b, a);
  }
  // Ring quads
  for (let r = 1; r < rings; r++) {
    const startA = 1 + (r - 1) * segments;
    const startB = 1 + r * segments;
    for (let s = 0; s < segments; s++) {
      const sn = (s + 1) % segments;
      const a = startA + s, b = startA + sn;
      const c = startB + sn, d = startB + s;
      indices.push(a, b, c, a, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), maxRadius * 2);
  return geo;
}
