import * as THREE from 'three';
import { fastWaterHeightAt } from './waves-math.js';
import { shipLocalToWorld } from './battle-math.js';

const WAKE_VERT = `
attribute float aAlpha;
varying vec2 vUv;
varying float vAlpha;
void main() {
  vUv = uv;
  vAlpha = aAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const WAKE_FRAG = `
uniform sampler2D uFoamTex;
uniform float uTime;
uniform vec3 uTint;
varying vec2 vUv;
varying float vAlpha;
void main() {
  float f1 = texture2D(uFoamTex, vec2(vUv.x * 2.2, vUv.y * 24.0 - uTime * 0.42)).r;
  float f2 = texture2D(uFoamTex, vec2(vUv.x * 4.5 + 0.37, vUv.y * 41.0 - uTime * 0.65)).r;
  float foam = f1 * 0.6 + f2 * 0.4;
  float lateral = pow(max(0.0, sin(vUv.x * 3.14159265)), 0.55);
  // Stronger prop wash along centerline near stern
  float centerWash = exp(-pow((vUv.x - 0.5) / 0.24, 2.0)) * (1.0 - vUv.y * 0.6) * 0.55;
  float a = vAlpha * lateral * clamp(smoothstep(0.3, 0.85, foam) + centerWash, 0.0, 1.0);
  if (a < 0.004) discard;
  gl_FragColor = vec4(uTint, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export class CarrierWakes {
  constructor(scene, foamTex, carriers) {
    this.scene = scene;
    this.foamTex = foamTex;
    this.trails = [];
    const N = 46;
    for (const c of carriers) {
      const positions = new Float32Array((N + 1) * 2 * 3);
      const uvs = new Float32Array((N + 1) * 2 * 2);
      const alphas = new Float32Array((N + 1) * 2);
      const indices = [];
      for (let i = 0; i <= N; i++) {
        uvs[(i * 2) * 2] = 0; uvs[(i * 2) * 2 + 1] = i / N;
        uvs[(i * 2 + 1) * 2] = 1; uvs[(i * 2 + 1) * 2 + 1] = i / N;
        if (i < N) {
          const a = i * 2, b = a + 1, d = a + 2, e = a + 3;
          indices.push(a, d, b, b, d, e);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1).setUsage(THREE.DynamicDrawUsage));
      geo.setIndex(indices);
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uFoamTex: { value: foamTex },
          uTime: { value: 0 },
          uTint: { value: new THREE.Color(0.85, 0.93, 0.98) }
        },
        vertexShader: WAKE_VERT,
        fragmentShader: WAKE_FRAG,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      scene.add(mesh);

      // Initialize history straight behind stern
      const hist = [];
      const stern = shipLocalToWorld(c, 0, 0, -160);
      for (let i = 0; i <= N; i++) {
        hist.push({ x: stern.x - Math.sin(c.heading) * i * 10, z: stern.z - Math.cos(c.heading) * i * 10 });
      }
      this.trails.push({ carrier: c, mesh, geo, mat, hist, emitAcc: 0, N });
    }
  }

  update(dt, waveTime, waves, ambientColor, visible = true) {
    for (const t of this.trails) {
      t.mesh.visible = visible;
      if (!visible) continue;
      const c = t.carrier;
      const stern = shipLocalToWorld(c, 0, 0, -160);
      t.emitAcc += dt;
      const interval = 0.24;
      while (t.emitAcc >= interval) {
        t.emitAcc -= interval;
        // Shift history: each node moves one step back in trail list
        for (let i = t.N; i > 0; i--) {
          t.hist[i].x = t.hist[i - 1].x;
          t.hist[i].z = t.hist[i - 1].z;
        }
      }
      t.hist[0].x = stern.x;
      t.hist[0].z = stern.z;

      t.mat.uniforms.uTime.value = waveTime;
      t.mat.uniforms.uTint.value.setRGB(0.88, 0.95, 1.0).multiply(ambientColor);
      const pos = t.geo.attributes.position.array;
      const alpha = t.geo.attributes.aAlpha.array;
      const strength = Math.min(1, c.speedKn / 13);

      for (let i = 0; i <= t.N; i++) {
        const p = t.hist[i];
        const pn = t.hist[Math.min(t.N, i + 1)];
        const pp = t.hist[Math.max(0, i - 1)];
        let dx = pn.x - pp.x, dz = pn.z - pp.z;
        const len = Math.hypot(dx, dz) || 1;
        dx /= len; dz /= len;
        const nx = -dz, nz = dx;
        const halfW = 13 + i * 1.35;
        const lx = p.x + nx * halfW, lz = p.z + nz * halfW;
        const rx = p.x - nx * halfW, rz = p.z - nz * halfW;
        const ly = (waves.length ? fastWaterHeightAt(lx, lz, waveTime, waves) : 0) + 0.42;
        const ry = (waves.length ? fastWaterHeightAt(rx, rz, waveTime, waves) : 0) + 0.42;
        const vi = i * 2;
        pos[vi * 3] = lx; pos[vi * 3 + 1] = ly; pos[vi * 3 + 2] = lz;
        pos[(vi + 1) * 3] = rx; pos[(vi + 1) * 3 + 1] = ry; pos[(vi + 1) * 3 + 2] = rz;
        const fade = Math.pow(1 - i / t.N, 1.5) * 0.68 * strength;
        alpha[vi] = fade; alpha[vi + 1] = fade;
      }
      t.geo.attributes.position.needsUpdate = true;
      t.geo.attributes.aAlpha.needsUpdate = true;
    }
  }
}
