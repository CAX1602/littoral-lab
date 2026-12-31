export class BattleAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noiseBuf = null;
    this.oceanGain = null;
    this.enabled = false;
    this.credits = 12;
  }

  ensure() {
    if (this.ctx || typeof window === 'undefined') return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(this.ctx.destination);

    const sr = this.ctx.sampleRate;
    const len = sr * 3;
    const buf = this.ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.2;
    }
    this.brownBuf = buf;

    const wbuf = this.ctx.createBuffer(1, sr * 2, sr);
    const wd = wbuf.getChannelData(0);
    for (let i = 0; i < wd.length; i++) wd[i] = Math.random() * 2 - 1;
    this.noiseBuf = wbuf;

    // Continuous ocean wind bed
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 320;
    this.oceanGain = this.ctx.createGain();
    this.oceanGain.gain.value = 0.22;
    src.connect(lp); lp.connect(this.oceanGain); this.oceanGain.connect(this.master);
    src.start();
  }

  toggle() {
    if (!this.enabled) {
      this.ensure();
      if (!this.ctx) return false;
      this.enabled = true;
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      if (this.master) this.master.gain.setTargetAtTime(0.55, this.ctx.currentTime, 0.08);
    } else {
      this.enabled = false;
      if (this.ctx && this.master) this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.05);
    }
    return this.enabled;
  }

  ready(cost, gainScale) {
    if (!this.enabled || !this.ctx || this.ctx.state !== 'running') return false;
    this.credits = Math.min(14, this.credits + 0.12);
    if (this.credits < cost || gainScale < 0.018) return false;
    this.credits -= cost;
    return true;
  }

  distGain(dist) {
    return 1 / (1 + Math.pow(Math.max(0, dist) / 380, 1.8));
  }

  noiseBurst({ dur = 1, type = 'lowpass', freq = 800, endFreq = 80, gain = 0.4, q = 1 }) {
    const ctx = this.ctx, t0 = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf || this.brownBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.Q.value = q;
    f.frequency.setValueAtTime(freq, t0);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0005, gain), t0);
    g.gain.exponentialRampToValueAtTime(0.0005, t0 + dur);
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t0, Math.random() * 1.2);
    src.stop(t0 + dur + 0.05);
  }

  tone({ type = 'sine', f0 = 90, f1 = 30, dur = 0.5, gain = 0.3 }) {
    const ctx = this.ctx, t0 = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t0);
    o.frequency.exponentialRampToValueAtTime(Math.max(15, f1), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(Math.max(0.0005, gain), t0);
    g.gain.exponentialRampToValueAtTime(0.0005, t0 + dur);
    o.connect(g); g.connect(this.master);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  }

  explosion(power = 1, dist = 0) {
    const gs = this.distGain(dist) * Math.min(1.5, power * 0.8);
    if (!this.ready(2.2, gs)) return;
    this.noiseBurst({ dur: 1.6 + power * 0.5, type: 'lowpass', freq: 950, endFreq: 60, gain: 0.85 * gs, q: 0.8 });
    this.tone({ f0: 78, f1: 24, dur: 0.9, gain: 0.6 * gs });
  }

  cannon(dist = 0) {
    const gs = this.distGain(dist);
    if (!this.ready(1, gs)) return;
    this.noiseBurst({ dur: 0.5, type: 'lowpass', freq: 1800, endFreq: 140, gain: 0.55 * gs });
    this.tone({ f0: 110, f1: 35, dur: 0.35, gain: 0.4 * gs });
  }

  missile(dist = 0) {
    const gs = this.distGain(dist);
    if (!this.ready(1.2, gs)) return;
    this.noiseBurst({ dur: 0.85, type: 'bandpass', freq: 600, endFreq: 2400, gain: 0.32 * gs, q: 1.6 });
  }

  catapult(dist = 0) {
    const gs = this.distGain(dist);
    if (!this.ready(1.4, gs)) return;
    this.noiseBurst({ dur: 1.7, type: 'bandpass', freq: 1400, endFreq: 700, gain: 0.42 * gs, q: 0.9 });
    this.tone({ f0: 65, f1: 40, dur: 0.3, gain: 0.25 * gs });
  }

  splash(dist = 0) {
    const gs = this.distGain(dist);
    if (!this.ready(1, gs)) return;
    this.noiseBurst({ dur: 0.9, type: 'bandpass', freq: 900, endFreq: 320, gain: 0.4 * gs, q: 1.1 });
  }

  update(dt, windSpeed, waveScale, rain) {
    this.credits = Math.min(14, this.credits + dt * 14);
    if (this.oceanGain && this.enabled) {
      this.oceanGain.gain.value = Math.min(0.65, 0.14 + windSpeed * 0.012 + waveScale * 0.5 + (rain ? 0.18 : 0));
    }
  }
}
