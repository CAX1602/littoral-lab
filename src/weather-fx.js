import * as THREE from 'three';

export class RainSystem {
  constructor(scene) {
    const count = 1900;
    const positions = new Float32Array(count * 2 * 3);
    const endFlag = new Float32Array(count * 2);
    let s = 654321;
    const rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = 0; i < count; i++) {
      const x = (rand() - 0.5) * 90, y = rand() * 46, z = (rand() - 0.5) * 90;
      for (let e = 0; e < 2; e++) {
        const idx = i * 2 + e;
        positions[idx * 3] = x; positions[idx * 3 + 1] = y; positions[idx * 3 + 2] = z;
        endFlag[idx] = e;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aEnd', new THREE.BufferAttribute(endFlag, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 100000);

    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uWindSlant: { value: 0.25 },
        uOpacity: { value: 0.35 }
      },
      vertexShader: `
        attribute float aEnd;
        uniform float uTime;
        uniform float uWindSlant;
        void main() {
          float speed = 32.0;
          float y = mod(position.y - uTime * speed, 46.0);
          float fallSpan = 46.0 - y;
          vec3 p = vec3(position.x + fallSpan * uWindSlant * 0.35, y - 8.0, position.z);
          p += vec3(-uWindSlant * 0.75, 0.95, 0.0) * aEnd;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        void main() {
          gl_FragColor = vec4(0.76, 0.84, 0.94, uOpacity);
        }
      `
    });
    this.lines = new THREE.LineSegments(geo, this.mat);
    this.lines.frustumCulled = false;
    this.lines.visible = false;
    scene.add(this.lines);
  }

  update(time, camera, windSpeed, rainAmount) {
    this.lines.visible = rainAmount > 0.01;
    if (!this.lines.visible) return;
    this.lines.position.set(camera.position.x, 0, camera.position.z);
    this.mat.uniforms.uTime.value = time;
    this.mat.uniforms.uWindSlant.value = Math.min(0.8, windSpeed / 32);
    this.mat.uniforms.uOpacity.value = (0.14 + 0.14 * Math.min(1, rainAmount)) * Math.min(1, rainAmount);
  }
}

export class SprayParticles {
  constructor(scene) {
    this.max = 420;
    this.items = [];
    this.pos = new Float32Array(this.max * 3);
    this.col = new Float32Array(this.max * 4);
    this.size = new Float32Array(this.max);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 100000);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `
        attribute float aSize;
        attribute vec4 aColor;
        varying vec4 vColor;
        void main() {
          vColor = aColor;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * (360.0 / max(1.0, -mv.z)), 1.0, 64.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying vec4 vColor;
        void main() {
          float d = length(gl_PointCoord - vec2(0.5)) * 2.0;
          float a = smoothstep(1.0, 0.3, d) * vColor.a;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vColor.rgb, a);
        }
      `
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.points.renderOrder = 15;
    scene.add(this.points);
  }

  burst(x, y, z, count = 28, power = 1) {
    for (let i = 0; i < count; i++) {
      if (this.items.length >= this.max) this.items.shift();
      const a = Math.random() * Math.PI * 2;
      const r = Math.random() * 2.4 * power;
      this.items.push({
        x: x + Math.cos(a) * r * 0.4,
        y: y + 0.15,
        z: z + Math.sin(a) * r * 0.4,
        vx: Math.cos(a) * r * 1.6,
        vy: (3.2 + Math.random() * 4.8) * Math.sqrt(power),
        vz: Math.sin(a) * r * 1.6,
        life: 0,
        maxLife: 0.7 + Math.random() * 0.6,
        size: 0.18 + Math.random() * 0.25 * power
      });
    }
  }

  update(dt) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const p = this.items[i];
      p.life += dt;
      if (p.life >= p.maxLife) this.items.splice(i, 1);
    }
    let n = 0;
    for (const p of this.items) {
      p.vy -= 9.8 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const t = p.life / p.maxLife;
      this.pos[n * 3] = p.x; this.pos[n * 3 + 1] = p.y; this.pos[n * 3 + 2] = p.z;
      this.col[n * 4] = 0.88; this.col[n * 4 + 1] = 0.95; this.col[n * 4 + 2] = 1.0;
      this.col[n * 4 + 3] = 0.85 * (1 - t);
      this.size[n] = p.size;
      n++;
    }
    for (let i = n; i < this.max; i++) {
      this.col[i * 4 + 3] = 0;
      this.size[i] = 0;
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.aColor.needsUpdate = true;
    this.points.geometry.attributes.aSize.needsUpdate = true;
  }
}

export class OceanAudio {
  constructor() {
    this.enabled = false;
    this.ctx = null;
  }

  toggle() {
    this.enabled = !this.enabled;
    if (this.enabled) this.ensure();
    if (this.ctx) {
      if (this.enabled && this.ctx.state === 'suspended') this.ctx.resume();
      this.master.gain.setTargetAtTime(this.enabled ? 0.85 : 0, this.ctx.currentTime, 0.1);
    }
    return this.enabled;
  }

  ensure() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    // Brown-ish noise buffer
    const len = ctx.sampleRate * 3;
    this.buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.025 * w) / 1.025;
      d[i] = last * 3.6;
    }

    // Surf channel modulated by slow LFO (waves washing in and out)
    const surfSrc = ctx.createBufferSource();
    surfSrc.buffer = this.buf;
    surfSrc.loop = true;
    this.surfFilter = ctx.createBiquadFilter();
    this.surfFilter.type = 'lowpass';
    this.surfFilter.frequency.value = 420;
    this.surfGain = ctx.createGain();
    this.surfGain.gain.value = 0.28;
    surfSrc.connect(this.surfFilter).connect(this.surfGain).connect(this.master);
    surfSrc.start();

    this.lfo = ctx.createOscillator();
    this.lfo.frequency.value = 0.13;
    this.lfoGain = ctx.createGain();
    this.lfoGain.gain.value = 140;
    this.lfo.connect(this.lfoGain).connect(this.surfFilter.frequency);
    this.lfo.start();

    // Wind channel
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = this.buf;
    windSrc.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 480;
    this.windFilter.Q.value = 1.4;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.05;
    windSrc.connect(this.windFilter).connect(this.windGain).connect(this.master);
    windSrc.start();
  }

  update(windSpeed, waveScale, rainAmount) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    this.surfFilter.frequency.setTargetAtTime(320 + windSpeed * 12 + waveScale * 120, t, 0.2);
    this.surfGain.gain.setTargetAtTime(0.16 + Math.min(0.35, waveScale * 0.12), t, 0.2);
    this.windFilter.frequency.setTargetAtTime(360 + windSpeed * 22, t, 0.3);
    this.windGain.gain.setTargetAtTime(0.02 + Math.min(0.32, windSpeed * 0.011) + rainAmount * 0.12, t, 0.3);
  }

  splash(power = 1) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buf;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(950, t);
    filter.frequency.exponentialRampToValueAtTime(260, t + 0.4);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(Math.min(0.8, 0.35 * power), t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
    src.connect(filter).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 0.5);
  }

  thunder() {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buf;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(180, t);
    filter.frequency.linearRampToValueAtTime(70, t + 2.0);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, t);
    g.gain.linearRampToValueAtTime(0.65, t + 0.12);
    g.gain.exponentialRampToValueAtTime(0.001, t + 2.2);
    src.connect(filter).connect(g).connect(this.master);
    src.start(t);
    src.stop(t + 2.3);
  }
}
