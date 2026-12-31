import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { SEA_PRESETS, MAX_RIPPLES, NUM_WAVES, computeWaveSpectrum } from './waves-math.js';
import {
  WATER_VERTEX_SHADER, WATER_FRAGMENT_SHADER, SKY_VERTEX_SHADER, SKY_FRAGMENT_SHADER,
  buildRadialOceanGeometry, createWaterNormalTexture, createFoamNoiseTexture
} from './ocean-shader.js';
import { RainSystem, SprayParticles } from './weather-fx.js';
import { terrainHeight } from './terrain-math.js';

export const WATER_STYLES = {
  azure: { shallow: 0x24c7c8, deep: 0x063d72, scatter: 0x1bc7a6 },
  deep: { shallow: 0x1a82ad, deep: 0x041f42, scatter: 0x1593a8 },
  lagoon: { shallow: 0x3be2ba, deep: 0x0b7280, scatter: 0x3ce8b4 },
  polar: { shallow: 0x64c9d8, deep: 0x123c56, scatter: 0x5ee0e6 },
  stormy: { shallow: 0x3d7178, deep: 0x0d272f, scatter: 0x328186 }
};

export const LIGHT_PRESETS = {
  noon: {
    skyTop: 0x2474cc, skyHorizon: 0xc2e2f5, sunDir: [-0.42, 0.52, -0.74], sunColor: [1.0, 0.97, 0.91], sunColorScale: 1.2,
    cloudCover: 0.12, starAlpha: 0, fogColor: 0xbcdcf0, fogDensity: 0.00032, bioGlow: 0, sunGlint: 1.1,
    dirColor: 0xfff3dc, dirI: 2.8, hemiSky: 0xd9efff, hemiGround: 0x3c5260, hemiI: 1.15, exposure: 1.0, envIntensity: 0.55
  },
  dusk: {
    skyTop: 0x33477f, skyHorizon: 0xf6a25c, sunDir: [-0.68, 0.15, -0.72], sunColor: [1.35, 0.62, 0.28], sunColorScale: 1.1,
    cloudCover: 0.36, starAlpha: 0, fogColor: 0xc9937b, fogDensity: 0.00045, bioGlow: 0.06, sunGlint: 1.25,
    dirColor: 0xffa25c, dirI: 2.1, hemiSky: 0xf7b78e, hemiGround: 0x2d2c44, hemiI: 0.75, exposure: 1.04, envIntensity: 0.48
  },
  night: {
    skyTop: 0x040c1c, skyHorizon: 0x142c4c, sunDir: [-0.34, 0.46, -0.82], sunColor: [0.5, 0.72, 1.0], sunColorScale: 0.72,
    cloudCover: 0.16, starAlpha: 1.0, fogColor: 0x0d213a, fogDensity: 0.00055, bioGlow: 1.0, sunGlint: 1.4,
    dirColor: 0x8bb2ff, dirI: 0.95, hemiSky: 0x5c84c8, hemiGround: 0x0c1824, hemiI: 0.68, exposure: 1.15, envIntensity: 0.35
  },
  storm: {
    skyTop: 0x27333f, skyHorizon: 0x66737d, sunDir: [0.3, 0.7, -0.4], sunColor: [0.62, 0.68, 0.74], sunColorScale: 0.85,
    cloudCover: 0.92, starAlpha: 0, fogColor: 0x5f6d77, fogDensity: 0.0008, bioGlow: 0.12, sunGlint: 0.5,
    dirColor: 0xc8d2da, dirI: 1.45, hemiSky: 0x8f9ca8, hemiGround: 0x1c272c, hemiI: 1.05, exposure: 1.04, envIntensity: 0.42
  }
};

export function createSceneEnv(canvas) {
  const isSmallScreen = window.innerWidth <= 860;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isSmallScreen ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xbcdcf0, 1500, 7200);

  const camera = new THREE.PerspectiveCamera(43, window.innerWidth / window.innerHeight, 0.35, 16000);
  camera.position.set(1120, 860, 1460);

  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.maxPolarAngle = Math.PI * 0.488;
  controls.minDistance = 6;
  controls.maxDistance = 6800;
  controls.target.set(120, 10, 200);
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

  const hemiLight = new THREE.HemisphereLight(0xd9efff, 0x3c5260, 1.15);
  scene.add(hemiLight);
  const sunLight = new THREE.DirectionalLight(0xfff3dc, 2.8);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.bias = -0.0004;
  sunLight.shadow.normalBias = 0.15;
  sunLight.shadow.camera.left = -430;
  sunLight.shadow.camera.right = 430;
  sunLight.shadow.camera.top = 430;
  sunLight.shadow.camera.bottom = -430;
  sunLight.shadow.camera.near = 10;
  sunLight.shadow.camera.far = 1800;
  scene.add(sunLight, sunLight.target);

  const sharedUniforms = {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(-0.4, 0.7, -0.5).normalize() },
    uSunColor: { value: new THREE.Color(1, 1, 1) },
    uSkyTop: { value: new THREE.Color(0x2c7dd4) },
    uSkyHorizon: { value: new THREE.Color(0xbcdff3) },
    uCloudCover: { value: 0.14 },
    uStarAlpha: { value: 0 }
  };

  const normalTex = createWaterNormalTexture();
  const foamTex = createFoamNoiseTexture();
  const waterUniforms = {
    ...sharedUniforms,
    uWaveDir: { value: Array.from({ length: NUM_WAVES }, () => new THREE.Vector2(1, 0)) },
    uWaveData: { value: Array.from({ length: NUM_WAVES }, () => new THREE.Vector4(1, 1, 1, 0)) },
    uWavePhase: { value: new Array(NUM_WAVES).fill(0) },
    uRipples: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0, 0, -100, 0)) },
    uSwell: { value: new THREE.Vector4(0, 0, -100, 0) },
    uSwellVec: { value: new THREE.Vector4(1, 0, 17, 0) },
    uCenter: { value: new THREE.Vector2(0, 0) },
    uCamPos: { value: new THREE.Vector3() },
    uDeepColor: { value: new THREE.Color() },
    uShallowColor: { value: new THREE.Color() },
    uScatterColor: { value: new THREE.Color() },
    uFogColor: { value: new THREE.Color() },
    uFogDensity: { value: 0.00032 },
    uFoamStrength: { value: 0.65 },
    uDetailStrength: { value: 0.3 },
    uBioGlow: { value: 0 },
    uRain: { value: 0 },
    uSunGlint: { value: 1 },
    uNormalMap: { value: normalTex },
    uFoamTex: { value: foamTex },
    uAmbientColor: { value: new THREE.Color(1, 1, 1) },
    uUnderwater: { value: 0 }
  };

  const waterMat = new THREE.ShaderMaterial({
    uniforms: waterUniforms,
    vertexShader: WATER_VERTEX_SHADER,
    fragmentShader: WATER_FRAGMENT_SHADER,
    side: THREE.DoubleSide
  });
  const oceanMesh = new THREE.Mesh(buildRadialOceanGeometry(220, 200, 4200), waterMat);
  oceanMesh.frustumCulled = false;
  scene.add(oceanMesh);

  const skyMat = new THREE.ShaderMaterial({
    uniforms: { ...sharedUniforms },
    vertexShader: SKY_VERTEX_SHADER,
    fragmentShader: SKY_FRAGMENT_SHADER,
    side: THREE.BackSide,
    depthWrite: false
  });
  const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(260, 32, 16), skyMat);
  skyMesh.renderOrder = -10;
  skyMesh.frustumCulled = false;
  scene.add(skyMesh);

  // PMREM environment cache
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envCache = new Map();
  function buildEnvTexture(id) {
    if (envCache.has(id)) return envCache.get(id);
    const p = LIGHT_PRESETS[id] || LIGHT_PRESETS.noon;
    const envScene = new THREE.Scene();
    const domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      uniforms: {
        cTop: { value: new THREE.Color(p.skyTop) },
        cHor: { value: new THREE.Color(p.skyHorizon) },
        sunDir: { value: new THREE.Vector3(...p.sunDir).normalize() },
        cSun: { value: new THREE.Color(...p.sunColor) }
      },
      vertexShader: 'varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: `uniform vec3 cTop; uniform vec3 cHor; uniform vec3 sunDir; uniform vec3 cSun;
        varying vec3 vP;
        void main(){ vec3 d = normalize(vP); float t = pow(clamp(d.y,0.0,1.0),0.6); vec3 col = mix(cHor, cTop, t);
        if (d.y < 0.0) col = mix(cHor*0.55, vec3(0.05,0.14,0.2), clamp(-d.y*3.0,0.0,1.0));
        float s = max(0.0, dot(d, normalize(sunDir))); col += cSun * (pow(s,40.0)*1.5 + pow(s,400.0)*6.0);
        gl_FragColor = vec4(col, 1.0); }`
    });
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(50, 32, 16), domeMat));
    const rt = pmrem.fromScene(envScene, 0.03);
    envCache.set(id, rt.texture);
    domeMat.dispose();
    return rt.texture;
  }

  const state = {
    windSpeed: SEA_PRESETS.breeze.windSpeed,
    waveScale: SEA_PRESETS.breeze.waveScale,
    waveLength: SEA_PRESETS.breeze.waveLength,
    windDir: SEA_PRESETS.breeze.windDir,
    spread: SEA_PRESETS.breeze.spread,
    steepness: SEA_PRESETS.breeze.steepness,
    foam: SEA_PRESETS.breeze.foam,
    rain: false,
    waterStyle: SEA_PRESETS.breeze.waterStyle,
    lightEnv: 'noon',
    seaPreset: 'breeze',
    waveTime: 0,
    rainAmount: 0
  };
  let spectrum = computeWaveSpectrum(state);

  function rebuildSpectrum() {
    spectrum = computeWaveSpectrum(state);
    spectrum.waves.forEach((w, i) => {
      waterUniforms.uWaveDir.value[i].set(w.dx, w.dz);
      waterUniforms.uWaveData.value[i].set(w.k, w.omega, w.a, w.q);
      waterUniforms.uWavePhase.value[i] = w.phase;
    });
    waterUniforms.uFoamStrength.value = state.foam;
    waterUniforms.uDetailStrength.value = 0.28 + Math.min(0.32, state.windSpeed * 0.011);
    return spectrum;
  }

  function applyWaterStyle(id) {
    const s = WATER_STYLES[id] || WATER_STYLES.azure;
    state.waterStyle = id;
    waterUniforms.uShallowColor.value.setHex(s.shallow);
    waterUniforms.uDeepColor.value.setHex(s.deep);
    waterUniforms.uScatterColor.value.setHex(s.scatter);
    document.querySelectorAll('[data-water]').forEach((b) => b.classList.toggle('active', b.dataset.water === id));
  }

  function applyLightPreset(id) {
    const p = LIGHT_PRESETS[id] || LIGHT_PRESETS.noon;
    state.lightEnv = id;
    sharedUniforms.uSkyTop.value.setHex(p.skyTop);
    sharedUniforms.uSkyHorizon.value.setHex(p.skyHorizon);
    sharedUniforms.uSunDir.value.set(p.sunDir[0], p.sunDir[1], p.sunDir[2]).normalize();
    sharedUniforms.uCloudCover.value = p.cloudCover;
    sharedUniforms.uStarAlpha.value = p.starAlpha;
    waterUniforms.uSunColor.value.setRGB(p.sunColor[0] * p.sunColorScale, p.sunColor[1] * p.sunColorScale, p.sunColor[2] * p.sunColorScale);
    waterUniforms.uFogColor.value.setHex(p.fogColor);
    waterUniforms.uFogDensity.value = p.fogDensity;
    waterUniforms.uBioGlow.value = p.bioGlow;
    waterUniforms.uSunGlint.value = p.sunGlint;
    if (id === 'night') waterUniforms.uAmbientColor.value.setRGB(0.12, 0.2, 0.34);
    else if (id === 'dusk') waterUniforms.uAmbientColor.value.setRGB(0.68, 0.52, 0.48);
    else if (id === 'storm') waterUniforms.uAmbientColor.value.setRGB(0.68, 0.74, 0.78);
    else waterUniforms.uAmbientColor.value.setRGB(0.92, 0.96, 1.0);
    scene.fog.color.setHex(p.fogColor);
    sunLight.color.setHex(p.dirColor);
    sunLight.intensity = p.dirI;
    hemiLight.color.setHex(p.hemiSky);
    hemiLight.groundColor.setHex(p.hemiGround);
    hemiLight.intensity = p.hemiI;
    renderer.toneMappingExposure = p.exposure;
    scene.environment = buildEnvTexture(id);
    scene.environmentIntensity = p.envIntensity;
    document.querySelectorAll('[data-light]').forEach((b) => b.classList.toggle('active', b.dataset.light === id));
  }

  function applySeaPreset(id) {
    const p = SEA_PRESETS[id];
    if (!p) return;
    Object.assign(state, {
      windSpeed: p.windSpeed, waveScale: p.waveScale, waveLength: p.waveLength, windDir: p.windDir,
      spread: p.spread, steepness: p.steepness, foam: p.foam, rain: p.rain, waterStyle: p.waterStyle, lightEnv: p.lightEnv, seaPreset: id
    });
    rebuildSpectrum();
    applyWaterStyle(p.waterStyle);
    applyLightPreset(p.lightEnv);
    document.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('active', b.dataset.preset === id));
  }

  rebuildSpectrum();
  applyWaterStyle(state.waterStyle);
  applyLightPreset('noon');
  document.querySelectorAll('[data-preset]').forEach((b) => b.classList.toggle('active', b.dataset.preset === 'breeze'));

  const rain = new RainSystem(scene);
  const spray = new SprayParticles(scene);

  function updateEnvironment(dt, cameraFocusX, cameraFocusZ) {
    state.waveTime += dt;
    sharedUniforms.uTime.value = state.waveTime;
    const rainTarget = state.rain ? 1 : 0;
    state.rainAmount += (rainTarget - state.rainAmount) * Math.min(1, dt * 4);
    if (state.rainAmount < 0.005 && rainTarget === 0) state.rainAmount = 0;
    waterUniforms.uRain.value = state.rainAmount;
    rain.update(state.waveTime, camera, state.windSpeed, state.rainAmount);
    spray.update(dt);

    skyMesh.position.copy(camera.position);
    waterUniforms.uCenter.value.set(cameraFocusX, cameraFocusZ);
    waterUniforms.uCamPos.value.copy(camera.position);

    // Keep directional shadow frustum centered on camera focus
    const ty = Math.max(0, terrainHeight(cameraFocusX, cameraFocusZ));
    sunLight.target.position.set(cameraFocusX, ty, cameraFocusZ);
    const sd = sharedUniforms.uSunDir.value;
    sunLight.position.set(cameraFocusX + sd.x * 900, ty + sd.y * 900, cameraFocusZ + sd.z * 900);
    sunLight.target.updateMatrixWorld();
  }

  return {
    renderer, scene, camera, controls, sunLight, hemiLight, waterMat, waterUniforms, skyMesh,
    foamTex, state, rain, spray,
    getSpectrum: () => spectrum,
    rebuildSpectrum, applyWaterStyle, applyLightPreset, applySeaPreset, updateEnvironment
  };
}
