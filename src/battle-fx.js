import * as THREE from 'three';
import { terrainHeight, terrainNormal } from './terrain-math.js';

const PARTICLE_VERT = `
attribute vec3 iOffset;
attribute float iScale;
attribute vec4 iColor;
attribute float iSeed;
varying vec2 vUv;
varying vec4 vColor;
varying float vSeed;
void main() {
  vUv = uv;
  vColor = iColor;
  vSeed = iSeed;
  vec4 mvCenter = modelViewMatrix * vec4(iOffset, 1.0);
  mvCenter.xy += position.xy * iScale;
  gl_Position = projectionMatrix * mvCenter;
}
`;

const PARTICLE_FRAG = `
varying vec2 vUv;
varying vec4 vColor;
varying float vSeed;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  // Soft organic cloud puff edge
  float ang = atan(p.y, p.x);
  float wobble = 0.84 + 0.10 * sin(ang * 3.0 + vSeed * 17.0) + 0.06 * sin(ang * 7.0 - vSeed * 31.0);
  float alpha = smoothstep(wobble, wobble * 0.32, r) * vColor.a;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(vColor.rgb, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

class PuffPool {
  constructor(scene, max, additive = false) {
    this.max = max;
    this.items = [];
    const base = new THREE.PlaneGeometry(2, 2);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.attributes.position = base.attributes.position;
    geo.attributes.uv = base.attributes.uv;
    this.offsets = new Float32Array(max * 3);
    this.scales = new Float32Array(max);
    this.colors = new Float32Array(max * 4);
    this.seeds = new Float32Array(max);
    geo.setAttribute('iOffset', new THREE.InstancedBufferAttribute(this.offsets, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('iScale', new THREE.InstancedBufferAttribute(this.scales, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('iColor', new THREE.InstancedBufferAttribute(this.colors, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('iSeed', new THREE.InstancedBufferAttribute(this.seeds, 1).setUsage(THREE.DynamicDrawUsage));
    geo.instanceCount = 0;
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 6 : 5;
    scene.add(this.mesh);
  }

  spawn(o) {
    if (this.items.length >= this.max) this.items.shift();
    this.items.push({
      x: o.x, y: o.y, z: o.z,
      vx: o.vx || 0, vy: o.vy || 0, vz: o.vz || 0,
      age: 0, life: o.life || 2,
      s0: o.s0 || 1, s1: o.s1 || 4,
      r: o.r ?? 1, g: o.g ?? 1, b: o.b ?? 1, a: o.a ?? 0.7,
      grav: o.grav || 0, drag: o.drag ?? 1.2,
      fadeIn: o.fadeIn ?? 0.08,
      seed: Math.random()
    });
  }

  update(dt) {
    const alive = [];
    let n = 0;
    for (const p of this.items) {
      p.age += dt;
      if (p.age >= p.life) continue;
      const dragK = Math.exp(-p.drag * dt);
      p.vx *= dragK; p.vz *= dragK;
      p.vy = p.vy * dragK - p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      alive.push(p);
      const u = p.age / p.life;
      const sz = p.s0 + (p.s1 - p.s0) * (1 - Math.pow(1 - u, 1.7));
      const alpha = p.a * Math.min(1, p.age / Math.max(1e-3, p.fadeIn * p.life)) * (1 - u) * (1 - u * 0.35);
      this.offsets[n * 3] = p.x; this.offsets[n * 3 + 1] = p.y; this.offsets[n * 3 + 2] = p.z;
      this.scales[n] = Math.max(0.02, sz);
      this.colors[n * 4] = p.r; this.colors[n * 4 + 1] = p.g; this.colors[n * 4 + 2] = p.b; this.colors[n * 4 + 3] = alpha;
      this.seeds[n] = p.seed;
      n++;
    }
    this.items = alive;
    this.geo.instanceCount = n;
    this.geo.attributes.iOffset.needsUpdate = true;
    this.geo.attributes.iScale.needsUpdate = true;
    this.geo.attributes.iColor.needsUpdate = true;
    this.geo.attributes.iSeed.needsUpdate = true;
  }

  clear() {
    this.items.length = 0;
    this.geo.instanceCount = 0;
  }
}

export class BattleFX {
  constructor(scene) {
    this.scene = scene;
    this.smoke = new PuffPool(scene, 2100, false);
    this.glow = new PuffPool(scene, 900, true);
    this.enabled = true;
    this.particleQuality = 1;
    this.time = 0;

    // Pooled expanding shockwave rings
    this.rings = [];
    const ringGeo = new THREE.RingGeometry(0.62, 1.0, 36);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 18; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffd29a, transparent: true, opacity: 0, depthWrite: false });
      const m = new THREE.Mesh(ringGeo, mat);
      m.visible = false;
      m.renderOrder = 4;
      scene.add(m);
      this.rings.push({ mesh: m, age: 0, life: 1, maxR: 20, active: false });
    }

    // Scorch craters (dark circles oriented to terrain normal, ring buffer)
    this.scorches = [];
    this.scorchIdx = 0;
    const scGeo = new THREE.CircleGeometry(1, 18);
    scGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < 90; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0x1d1b18, transparent: true, opacity: 0.62, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
      const m = new THREE.Mesh(scGeo, mat);
      m.visible = false;
      m.renderOrder = 2;
      scene.add(m);
      this.scorches.push(m);
    }

    // Projectile tracers: instanced body + line segments for shell tracers
    this.maxProj = 420;
    const pGeo = new THREE.BoxGeometry(0.55, 0.55, 3.6);
    const pMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.projMesh = new THREE.InstancedMesh(pGeo, pMat, this.maxProj);
    this.projMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.projMesh.frustumCulled = false;
    this.projMesh.count = 0;
    const cInit = new THREE.Color(1, 0.8, 0.3);
    for (let i = 0; i < this.maxProj; i++) this.projMesh.setColorAt(i, cInit);
    scene.add(this.projMesh);

    const linePos = new Float32Array(this.maxProj * 2 * 3);
    const lineCol = new Float32Array(this.maxProj * 2 * 3);
    const lGeo = new THREE.BufferGeometry();
    lGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3).setUsage(THREE.DynamicDrawUsage));
    lGeo.setAttribute('color', new THREE.BufferAttribute(lineCol, 3).setUsage(THREE.DynamicDrawUsage));
    lGeo.setDrawRange(0, 0);
    this.tracerLines = new THREE.LineSegments(lGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.tracerLines.frustumCulled = false;
    this.tracerLines.renderOrder = 7;
    scene.add(this.tracerLines);

    // AA tracer streak pool (fast bright dashes flying from AA guns)
    this.aaStreaks = [];

    // Pooled flash point light for big explosions near camera
    this.flashLight = new THREE.PointLight(0xff9d42, 0, 260, 1.6);
    this.scene.add(this.flashLight);
    this.flashPower = 0;

    // Ground target marker (strike beacon ring + light pillar)
    this.targetBeacon = this.makeBeacon(0xff5533);
    this.targetBeacon.visible = false;
    scene.add(this.targetBeacon);
    this.beaconTTL = 0;

    this.orderRings = [];
    for (let i = 0; i < 6; i++) {
      const grp = this.makeBeacon(0x4dff88, true);
      grp.visible = false;
      scene.add(grp);
      this.orderRings.push({ group: grp, ttl: 0, max: 8 });
    }
    this.orderRingIdx = 0;

    // 3D selection ring for selected tanks (InstancedMesh flat cyan rings)
    const selGeo = new THREE.RingGeometry(5.4, 6.3, 32);
    selGeo.rotateX(-Math.PI / 2);
    this.selRingMesh = new THREE.InstancedMesh(selGeo, new THREE.MeshBasicMaterial({ color: 0x4fd2ff, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide }), 64);
    this.selRingMesh.frustumCulled = false;
    this.selRingMesh.count = 0;
    scene.add(this.selRingMesh);

    // Enemy target highlight ring
    this.enemyRing = new THREE.Mesh(
      (() => { const g = new THREE.RingGeometry(7.5, 9.0, 36); g.rotateX(-Math.PI / 2); return g; })(),
      new THREE.MeshBasicMaterial({ color: 0xff5544, transparent: true, opacity: 0.95, depthWrite: false })
    );
    this.enemyRing.visible = false;
    scene.add(this.enemyRing);

    this._m4 = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this._up = new THREE.Vector3(0, 1, 0);
    this._col = new THREE.Color();

    // Per-wreck smoke emission accumulators
    this.wreckAcc = new Map();
  }

  makeBeacon(colorHex, flatOnly = false) {
    const g = new THREE.Group();
    const ringG = new THREE.RingGeometry(flatOnly ? 7 : 16, flatOnly ? 8.5 : 18.5, 48);
    ringG.rotateX(-Math.PI / 2);
    const ring = new THREE.Mesh(ringG, new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false }));
    ring.position.y = 1.2;
    g.add(ring);
    if (!flatOnly) {
      const pillarG = new THREE.CylinderGeometry(1.2, 3.8, 160, 16, 1, true);
      const pillarM = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const pillar = new THREE.Mesh(pillarG, pillarM);
      pillar.position.y = 80;
      g.add(pillar);
      const innerG = new THREE.RingGeometry(5, 6.2, 32);
      innerG.rotateX(-Math.PI / 2);
      const inner = new THREE.Mesh(innerG, new THREE.MeshBasicMaterial({ color: 0xffd066, transparent: true, opacity: 0.95, depthWrite: false }));
      inner.position.y = 1.4;
      g.add(inner);
    }
    return g;
  }

  showOrderRing(x, y, z, colorHex = 0x4dff88) {
    const slot = this.orderRings[this.orderRingIdx];
    this.orderRingIdx = (this.orderRingIdx + 1) % this.orderRings.length;
    slot.group.position.set(x, y, z);
    slot.group.visible = true;
    slot.ttl = 7;
    slot.group.traverse((o) => {
      if (o.isMesh) o.material.color.setHex(colorHex);
    });
  }

  showTargetBeacon(x, y, z) {
    this.targetBeacon.position.set(x, y, z);
    this.targetBeacon.visible = true;
    this.beaconTTL = 26;
  }

  hideTargetBeacon() {
    this.targetBeacon.visible = false;
    this.beaconTTL = 0;
  }

  addScorch(x, y, z, radius) {
    const m = this.scorches[this.scorchIdx];
    this.scorchIdx = (this.scorchIdx + 1) % this.scorches.length;
    const n = terrainNormal(x, z);
    m.position.set(x, y + 0.26, z);
    m.quaternion.setFromUnitVectors(this._up, this._v.set(n.x, n.y, n.z));
    m.scale.setScalar(radius);
    m.visible = true;
  }

  spawnRing(x, y, z, maxR = 22, life = 1.1, color = 0xffd29a) {
    for (const r of this.rings) {
      if (!r.active) {
        r.active = true;
        r.age = 0; r.life = life; r.maxR = maxR;
        r.mesh.position.set(x, y + 0.4, z);
        r.mesh.material.color.setHex(color);
        r.mesh.visible = true;
        return;
      }
    }
  }

  explosion(x, y, z, power = 1, air = true) {
    const k = this.particleQuality;
    // Fireball core
    const nFire = Math.round((9 + power * 9) * k);
    for (let i = 0; i < nFire; i++) {
      const a = Math.random() * Math.PI * 2, u = Math.random() * 2 - 1;
      const rr = Math.sqrt(1 - u * u);
      const spd = (5 + Math.random() * 12) * power;
      this.glow.spawn({
        x: x + (Math.random() - 0.5) * 3, y: y + 1 + Math.random() * 2.5, z: z + (Math.random() - 0.5) * 3,
        vx: rr * Math.cos(a) * spd, vy: u * spd * 0.7 + 9 * power, vz: rr * Math.sin(a) * spd,
        life: 0.45 + Math.random() * 0.55 * power,
        s0: 3.2 * power, s1: (11 + Math.random() * 6) * power,
        r: 1.0, g: 0.52 + Math.random() * 0.32, b: 0.16, a: 0.95, grav: -3, drag: 2.6
      });
    }
    // Rising smoke plume
    const nSmoke = Math.round((12 + power * 13) * k);
    for (let i = 0; i < nSmoke; i++) {
      const grey = 0.12 + Math.random() * 0.12;
      this.smoke.spawn({
        x: x + (Math.random() - 0.5) * 5 * power, y: y + 1.5 + Math.random() * 3, z: z + (Math.random() - 0.5) * 5 * power,
        vx: (Math.random() - 0.5) * 11 * power, vy: 6 + Math.random() * 11 * power, vz: (Math.random() - 0.5) * 11 * power,
        life: 3.2 + Math.random() * 3.4,
        s0: 3.5 * power, s1: (18 + Math.random() * 12) * power,
        r: grey, g: grey * 0.98, b: grey * 0.94, a: 0.76, grav: -2.2, drag: 1.1
      });
    }
    // Dirt / debris sparks
    const nSpark = Math.round(12 * k);
    for (let i = 0; i < nSpark; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (14 + Math.random() * 28) * power;
      this.glow.spawn({
        x, y: y + 1.5, z,
        vx: Math.cos(a) * spd, vy: 12 + Math.random() * 24 * power, vz: Math.sin(a) * spd,
        life: 0.6 + Math.random() * 0.7,
        s0: 0.9, s1: 0.3,
        r: 1.0, g: 0.75, b: 0.35, a: 1, grav: 32, drag: 0.4
      });
    }
    if (!air && y < terrainHeight(x, z) + 4) {
      this.spawnRing(x, terrainHeight(x, z), z, 22 * power, 1.15);
      this.addScorch(x, terrainHeight(x, z), z, 5.2 * power);
    } else if (y < terrainHeight(x, z) + 6) {
      this.addScorch(x, y, z, 4.5 * power);
    }
    this.flashLight.position.set(x, y + 8, z);
    this.flashPower = Math.max(this.flashPower, 90 * power);
  }

  waterPlume(x, y, z, power = 1) {
    const n = Math.round(18 * power * this.particleQuality);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, r0 = Math.random() * 5 * power;
      this.smoke.spawn({
        x: x + Math.cos(a) * r0, y: y + 0.5, z: z + Math.sin(a) * r0,
        vx: Math.cos(a) * (3 + Math.random() * 7) * power, vy: (16 + Math.random() * 20) * power, vz: Math.sin(a) * (3 + Math.random() * 7) * power,
        life: 2.2 + Math.random() * 1.8,
        s0: 3.2 * power, s1: (11 + Math.random() * 8) * power,
        r: 0.92, g: 0.96, b: 0.98, a: 0.82, grav: 18, drag: 0.9
      });
    }
    this.spawnRing(x, y, z, 34 * power, 1.8, 0xeaf6ff);
  }

  handleEvent(ev) {
    if (!this.enabled) return;
    switch (ev.type) {
      case 'muzzle': {
        const spd = Math.hypot(ev.vx || 0, ev.vz || 0) || 1;
        this.glow.spawn({ x: ev.x, y: ev.y, z: ev.z, vx: (ev.vx || 0) / spd * 8, vy: 1, vz: (ev.vz || 0) / spd * 8, life: 0.16, s0: 3.2, s1: 6.5, r: 1, g: 0.82, b: 0.42, a: 0.95, drag: 3 });
        this.smoke.spawn({ x: ev.x, y: ev.y, z: ev.z, vx: (ev.vx || 0) / spd * 14, vy: 3, vz: (ev.vz || 0) / spd * 14, life: 1.5, s0: 2.4, s1: 8, r: 0.75, g: 0.73, b: 0.68, a: 0.42, drag: 2 });
        break;
      }
      case 'shellBoom': this.explosion(ev.x, ev.y, ev.z, ev.power || 0.9, false); break;
      case 'bombBoom':
      case 'missileBoom': this.explosion(ev.x, ev.y, ev.z, ev.power || 1.5, true); break;
      case 'explosion': this.explosion(ev.x, ev.y, ev.z, ev.power || 1.4, true); break;
      case 'tankDestroyed':
        this.explosion(ev.x, ev.y, ev.z, 1.85, false);
        for (let i = 0; i < 6; i++) {
          this.glow.spawn({ x: ev.x, y: ev.y + 2, z: ev.z, vx: (Math.random() - 0.5) * 30, vy: 14 + Math.random() * 22, vz: (Math.random() - 0.5) * 30, life: 1.3, s0: 3, s1: 1, r: 1, g: 0.4, b: 0.1, a: 1, grav: 22, drag: 0.6 });
        }
        break;
      case 'structureDown':
        this.explosion(ev.x, ev.y, ev.z, ev.power || 2.2, false);
        this.spawnRing(ev.x, ev.y, ev.z, 55, 1.5, 0xffb070);
        break;
      case 'waterPlume': this.waterPlume(ev.x, ev.y, ev.z, ev.power || 1); break;
      case 'catSteam': {
        this.smoke.spawn({
          x: ev.x + (Math.random() - 0.5) * 2.5, y: ev.y, z: ev.z + (Math.random() - 0.5) * 2.5,
          vx: (Math.random() - 0.5) * 5, vy: 1.6 + Math.random() * 2, vz: -4 - Math.random() * 5,
          life: 1.4 + Math.random() * 0.8,
          s0: 2.4 * (ev.power || 1), s1: 9.5 * (ev.power || 1),
          r: 0.93, g: 0.96, b: 0.99, a: 0.45, grav: -0.8, drag: 1.4
        });
        break;
      }
      case 'liftoff': {
        for (let i = 0; i < 8; i++) {
          this.smoke.spawn({ x: ev.x, y: ev.y - 2, z: ev.z - i * 1.4, vx: (Math.random() - 0.5) * 4, vy: -1, vz: -8, life: 1.6, s0: 2.5, s1: 10, r: 0.95, g: 0.97, b: 1, a: 0.32, drag: 1.8 });
        }
        break;
      }
      case 'hookCatch':
        for (let i = 0; i < 4; i++) this.smoke.spawn({ x: ev.x + (Math.random() - 0.5) * 4, y: ev.y - 1.8, z: ev.z, vx: (Math.random() - 0.5) * 6, vy: 2, vz: (Math.random() - 0.5) * 6, life: 1.2, s0: 1.5, s1: 5, r: 0.8, g: 0.8, b: 0.8, a: 0.3, drag: 2 });
        break;
      case 'missileTrail':
        if (ev.sam) {
          const blue = ev.team === 'blue';
          this.smoke.spawn({ x: ev.x, y: ev.y, z: ev.z, vx: (Math.random() - 0.5) * 0.8, vy: 0.5, vz: (Math.random() - 0.5) * 0.8, life: 0.95, s0: 1.0, s1: 3.2, r: blue ? 0.86 : 0.94, g: blue ? 0.95 : 0.9, b: blue ? 1 : 0.86, a: 0.46, drag: 1.5 });
          this.glow.spawn({ x: ev.x, y: ev.y, z: ev.z, life: 0.1, s0: 1.8, s1: 0.9, r: blue ? 0.3 : 1, g: blue ? 0.88 : 0.55, b: blue ? 1 : 0.2, a: 0.95, drag: 1 });
        } else {
          this.smoke.spawn({ x: ev.x, y: ev.y, z: ev.z, vx: (Math.random() - 0.5) * 1.2, vy: 0.8, vz: (Math.random() - 0.5) * 1.2, life: 1.7, s0: 1.3, s1: 5.6, r: 0.93, g: 0.93, b: 0.92, a: 0.52, drag: 1.5 });
          this.glow.spawn({ x: ev.x, y: ev.y, z: ev.z, life: 0.12, s0: 1.6, s1: 0.8, r: 1, g: 0.7, b: 0.3, a: 0.9, drag: 1 });
        }
        break;
      case 'weaponRelease':
        if (ev.kind === 'missile') {
          for (let i = 0; i < 5; i++) this.smoke.spawn({ x: ev.x, y: ev.y, z: ev.z, vx: (Math.random() - 0.5) * 8, vy: -2, vz: (Math.random() - 0.5) * 8, life: 1.1, s0: 2, s1: 6, r: 0.92, g: 0.92, b: 0.9, a: 0.5, drag: 2 });
        }
        break;
      case 'aaAirburst': {
        // Compact short-lived flak/SAM proximity burst colored by firing team (blue=cyan, red=orange)
        const sc = ev.kindLabel === 'flak' ? 0.65 : 1.0;
        const blue = ev.team === 'blue';
        this.glow.spawn({ x: ev.x, y: ev.y, z: ev.z, life: 0.15, s0: 2.2 * sc, s1: 4.0 * sc, r: blue ? 0.45 : 1, g: blue ? 0.88 : 0.62, b: blue ? 1 : 0.24, a: 0.95 });
        for (let i = 0; i < 4; i++) {
          this.smoke.spawn({
            x: ev.x + (Math.random() - 0.5) * 3, y: ev.y + (Math.random() - 0.5) * 2, z: ev.z + (Math.random() - 0.5) * 3,
            vx: (Math.random() - 0.5) * 3, vy: 1.2 + Math.random(), vz: (Math.random() - 0.5) * 3,
            life: 1.45 + Math.random() * 0.5, s0: 1.7 * sc, s1: 4.8 * sc,
            r: blue ? 0.42 : 0.28, g: blue ? 0.36 : 0.28, b: blue ? 0.32 : 0.28, a: 0.55, drag: 1.5
          });
        }
        break;
      }
      case 'interceptPuff': {
        // Incoming enemy shell/missile destroyed mid-air by CIWS (small crisp spark burst at intercepted point)
        for (let i = 0; i < 6; i++) {
          this.glow.spawn({ x: ev.x, y: ev.y, z: ev.z, vx: (Math.random() - 0.5) * 24, vy: (Math.random() - 0.5) * 24, vz: (Math.random() - 0.5) * 24, life: 0.35, s0: 1.3, s1: 0.4, r: 0.6, g: 0.95, b: 1, a: 0.95, drag: 2 });
        }
        this.smoke.spawn({ x: ev.x, y: ev.y, z: ev.z, life: 0.8, s0: 1.5, s1: 4.2, r: 0.65, g: 0.7, b: 0.72, a: 0.45 });
        break;
      }
      case 'ciwsFlash': {
        this.glow.spawn({ x: ev.x, y: ev.y, z: ev.z, life: 0.08, s0: 1.6, s1: 2.8, r: 0.5, g: 0.92, b: 1, a: 0.85 });
        break;
      }
      case 'redJetDown': {
        this.explosion(ev.x, ev.y, ev.z, 1.85, true);
        for (let i = 0; i < 10; i++) {
          this.smoke.spawn({ x: ev.x + (Math.random() - 0.5) * 6, y: ev.y + (Math.random() - 0.5) * 4, z: ev.z + (Math.random() - 0.5) * 6, vx: (Math.random() - 0.5) * 10, vy: -6 - Math.random() * 8, vz: (Math.random() - 0.5) * 10, life: 3.2, s0: 3, s1: 12, r: 0.18, g: 0.16, b: 0.15, a: 0.62, grav: -4 });
        }
        break;
      }
      case 'flak': {
        this.glow.spawn({ x: ev.x, y: ev.y, z: ev.z, life: 0.15, s0: 2.2, s1: 4, r: 1, g: 0.68, b: 0.28, a: 0.95 });
        this.smoke.spawn({ x: ev.x, y: ev.y, z: ev.z, vx: 0, vy: 1.4, vz: 0, life: 1.6, s0: 1.7, s1: 4.8, r: 0.28, g: 0.28, b: 0.29, a: 0.55, drag: 1.5 });
        break;
      }
      case 'jetSparks': {
        for (let i = 0; i < 8; i++) {
          this.glow.spawn({ x: ev.x, y: ev.y, z: ev.z, vx: (Math.random() - 0.5) * 34, vy: (Math.random() - 0.2) * 26, vz: (Math.random() - 0.5) * 34, life: 0.5 + Math.random() * 0.3, s0: 1.1, s1: 0.3, r: 1, g: 0.75, b: 0.3, a: 1, grav: 18, drag: 0.6 });
        }
        break;
      }
      case 'jetDamageSmoke': {
        this.smoke.spawn({ x: ev.x, y: ev.y, z: ev.z, vx: (Math.random() - 0.5) * 1.5, vy: 0.8, vz: (Math.random() - 0.5) * 1.5, life: 1.3, s0: 1.1, s1: 3.6, r: 0.2, g: 0.2, b: 0.2, a: 0.4, drag: 1 });
        break;
      }
      case 'samGroundDust': {
        for (let i = 0; i < 4; i++) {
          this.smoke.spawn({ x: ev.x + (Math.random() - 0.5) * 3, y: ev.y + 0.5, z: ev.z + (Math.random() - 0.5) * 3, vx: (Math.random() - 0.5) * 5, vy: 3.5 + Math.random() * 3, vz: (Math.random() - 0.5) * 5, life: 1.8, s0: 1.8, s1: 6.5, r: 0.5, g: 0.45, b: 0.36, a: 0.5, grav: 3, drag: 2 });
        }
        break;
      }
      case 'flakTracer': {
        const dx = ev.x1 - ev.x0, dy = ev.y1 - ev.y0, dz = ev.z1 - ev.z0;
        const d = Math.hypot(dx, dy, dz) || 1;
        const spd = 290;
        this.aaStreaks.push({ x: ev.x0, y: ev.y0, z: ev.z0, vx: (dx / d) * spd, vy: (dy / d) * spd, vz: (dz / d) * spd, life: d / spd });
        if (this.aaStreaks.length > 80) this.aaStreaks.shift();
        break;
      }
      case 'moveOrder': this.showOrderRing(ev.x, ev.y, ev.z, ev.kind === 'fleet' ? 0x35d8ff : 0x5dff8c); break;
      case 'strikeTargetDesignated': this.showTargetBeacon(ev.x, ev.y, ev.z); break;
      case 'jetDown': this.explosion(ev.x, ev.y, ev.z, 2.0, true); break;
      case 'jetRecovered': if (this.beaconTTL < 20) this.beaconTTL = Math.min(this.beaconTTL, 16); break;
      default: break;
    }
  }

  update(dt, world, camera, selectedTankIds, selectedEnemyKey) {
    this.time += dt;
    this.smoke.update(dt);
    this.glow.update(dt);

    // Rings animation
    for (const r of this.rings) {
      if (!r.active) continue;
      r.age += dt;
      const u = r.age / r.life;
      if (u >= 1) { r.active = false; r.mesh.visible = false; continue; }
      const s = 2 + (r.maxR - 2) * (1 - Math.pow(1 - u, 2.2));
      r.mesh.scale.set(s, 1, s);
      r.mesh.material.opacity = 0.75 * (1 - u);
    }

    // Beacon animations
    if (this.beaconTTL > 0) {
      this.beaconTTL -= dt;
      const pulse = 0.85 + 0.18 * Math.sin(this.time * 5.5);
      this.targetBeacon.scale.set(pulse, 1, pulse);
      this.targetBeacon.rotation.y += dt * 1.2;
      if (this.beaconTTL <= 0) this.targetBeacon.visible = false;
    }
    for (const o of this.orderRings) {
      if (o.ttl <= 0) continue;
      o.ttl -= dt;
      if (o.ttl <= 0) { o.group.visible = false; continue; }
      const s = 0.85 + 0.25 * Math.sin(this.time * 6);
      o.group.scale.set(s, 1, s);
    }

    // Persistent fires & black smoke on wrecks / destroyed structures
    const wreckEmitScale = this.particleQuality;
    for (const t of world.tanks) {
      if (t.alive) continue;
      const ageSinceDeath = world.time - t.deathTime;
      if (ageSinceDeath > 260) continue;
      const distCam = Math.hypot(t.x - camera.position.x, t.z - camera.position.z);
      if (distCam > 3800) continue;
      const acc = (this.wreckAcc.get(t.id) || 0) + dt;
      if (acc > 0.22) {
        this.wreckAcc.set(t.id, 0);
        // Dark oil smoke rising high
        this.smoke.spawn({
          x: t.x + (Math.random() - 0.5) * 2, y: t.y + 2.2, z: t.z + (Math.random() - 0.5) * 2,
          vx: (Math.random() - 0.5) * 2 + 1.2, vy: 4.5 + Math.random() * 2.5, vz: (Math.random() - 0.5) * 2,
          life: 5.5 + Math.random() * 3,
          s0: 2.2, s1: 14 * wreckEmitScale + 5,
          r: 0.09, g: 0.09, b: 0.09, a: 0.62, grav: -1.1, drag: 0.45
        });
        if (ageSinceDeath < 120) {
          this.glow.spawn({ x: t.x, y: t.y + 1.8, z: t.z, vx: 0, vy: 3, vz: 0, life: 0.5, s0: 2.6, s1: 4.2, r: 1, g: 0.45, b: 0.12, a: 0.65 });
        }
      } else {
        this.wreckAcc.set(t.id, acc);
      }
    }
    for (const s of world.structures) {
      if (s.alive) continue;
      const acc = (this.wreckAcc.get(s.id) || 0) + dt;
      if (acc > 0.28) {
        this.wreckAcc.set(s.id, 0);
        this.smoke.spawn({
          x: s.x + (Math.random() - 0.5) * 6, y: s.y + 4, z: s.z + (Math.random() - 0.5) * 6,
          vx: 1.8, vy: 7 + Math.random() * 3, vz: 0.8,
          life: 7.5, s0: 6, s1: 30, r: 0.1, g: 0.1, b: 0.1, a: 0.66, grav: -1.4, drag: 0.4
        });
        this.glow.spawn({ x: s.x + (Math.random() - 0.5) * 6, y: s.y + 2.5, z: s.z, life: 0.45, s0: 4, s1: 6, r: 1, g: 0.48, b: 0.14, a: 0.7 });
      } else {
        this.wreckAcc.set(s.id, acc);
      }
    }

    // AA streak dashes -> glow particles
    for (const st of this.aaStreaks) {
      st.life -= dt;
      st.x += st.vx * dt; st.y += st.vy * dt; st.z += st.vz * dt;
      this.glow.spawn({ x: st.x, y: st.y, z: st.z, life: 0.09, s0: 2.1, s1: 1.2, r: 1, g: 0.72, b: 0.25, a: 0.85 });
    }
    this.aaStreaks = this.aaStreaks.filter((s) => s.life > 0);

    // Projectile instanced meshes & tracer lines
    const projs = world.projectiles;
    const nP = Math.min(projs.length, this.maxProj);
    const linePos = this.tracerLines.geometry.attributes.position.array;
    const lineCol = this.tracerLines.geometry.attributes.color.array;
    let ln = 0;
    for (let i = 0; i < nP; i++) {
      const p = projs[i];
      this._v.set(p.x, p.y, p.z);
      const dir = new THREE.Vector3(p.vx, p.vy, p.vz);
      const spd = dir.length() || 1;
      dir.divideScalar(spd);
      this._q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
      if (p.kind === 'shell') this._s.set(0.7, 0.7, 1.4);
      else if (p.kind === 'missile' || p.kind === 'sam') this._s.set(1.4, 1.4, 3.4);
      else if (p.kind === 'aaShell' || p.kind === 'ciws') this._s.set(1.0, 1.0, 2.2);
      else this._s.set(2.2, 2.2, 2.4);
      this._m4.compose(this._v, this._q, this._s);
      this.projMesh.setMatrixAt(i, this._m4);
      this._col.setHex(
        p.kind === 'shell' ? (p.team === 'blue' ? 0xffd26a : 0xff7a4a)
          : p.kind === 'sam' ? (p.team === 'blue' ? 0x8ef4ff : 0xff5f3a)
          : p.kind === 'aaShell' ? 0xffc27a
          : p.kind === 'ciws' ? 0xaef6ff
          : p.kind === 'missile' ? 0xfff1c2 : 0x4a4f55
      );
      this.projMesh.setColorAt(i, this._col);

      if (p.kind === 'shell' || p.kind === 'sam' || p.kind === 'aaShell' || p.kind === 'ciws') {
        const tail = p.kind === 'ciws' ? 22 : p.kind === 'sam' ? 28 : p.kind === 'aaShell' ? 30 : 16;
        linePos[ln * 6] = p.x; linePos[ln * 6 + 1] = p.y; linePos[ln * 6 + 2] = p.z;
        linePos[ln * 6 + 3] = p.x - (p.vx / spd) * tail;
        linePos[ln * 6 + 4] = p.y - (p.vy / spd) * tail;
        linePos[ln * 6 + 5] = p.z - (p.vz / spd) * tail;
        let r = 1, g = 0.5, b = 0.2;
        if (p.kind === 'ciws' || (p.kind === 'sam' && p.team === 'blue')) { r = 0.35; g = 0.88; b = 1; }
        else if (p.kind === 'sam') { r = 1; g = 0.28; b = 0.14; }
        else if (p.kind === 'shell') { r = 1; g = p.team === 'blue' ? 0.82 : 0.38; b = p.team === 'blue' ? 0.32 : 0.2; }
        lineCol[ln * 6] = r * 0.25; lineCol[ln * 6 + 1] = g * 0.25; lineCol[ln * 6 + 2] = b * 0.25;
        lineCol[ln * 6 + 3] = r; lineCol[ln * 6 + 4] = g; lineCol[ln * 6 + 5] = b;
        ln++;
      }
    }
    this.projMesh.count = nP;
    this.projMesh.instanceMatrix.needsUpdate = true;
    if (this.projMesh.instanceColor) this.projMesh.instanceColor.needsUpdate = true;
    this.tracerLines.geometry.setDrawRange(0, ln * 2);
    this.tracerLines.geometry.attributes.position.needsUpdate = true;
    this.tracerLines.geometry.attributes.color.needsUpdate = true;

    // Flash light decay
    this.flashPower *= Math.exp(-dt * 12);
    this.flashLight.intensity = this.flashPower;

    // Selection rings on chosen blue tanks
    const selSet = new Set(selectedTankIds || []);
    let sn = 0;
    for (const t of world.tanks) {
      if (!t.alive || sn >= 64) continue;
      if (selSet.has(t.id) || t.id === world.playerTankId) {
        this._m4.makeTranslation(t.x, t.y + 0.45, t.z);
        this.selRingMesh.setMatrixAt(sn++, this._m4);
      }
    }
    this.selRingMesh.count = sn;
    this.selRingMesh.instanceMatrix.needsUpdate = true;

    // Enemy target ring
    let enemyShown = false;
    if (selectedEnemyKey) {
      const info = world.getTargetInfo(selectedEnemyKey);
      if (info && info.alive) {
        this.enemyRing.position.set(info.x, (info.kind === 'tank' ? info.ref.y : info.ref.y) + 0.6, info.z);
        const s = 1 + 0.1 * Math.sin(this.time * 6);
        this.enemyRing.scale.set(s, 1, s);
        this.enemyRing.visible = true;
        enemyShown = true;
      }
    }
    if (!enemyShown) this.enemyRing.visible = false;
  }

  reset() {
    this.smoke.clear();
    this.glow.clear();
    for (const r of this.rings) { r.active = false; r.mesh.visible = false; }
    for (const s of this.scorches) s.visible = false;
    for (const o of this.orderRings) { o.ttl = 0; o.group.visible = false; }
    this.hideTargetBeacon();
    this.aaStreaks.length = 0;
    this.wreckAcc.clear();
    this.projMesh.count = 0;
    this.tracerLines.geometry.setDrawRange(0, 0);
  }
}
