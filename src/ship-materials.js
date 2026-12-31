import * as THREE from 'three';

export function createShipMaterials() {
  const paintMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.56,
    metalness: 0.24
  });
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.08
  });
  const elevatorMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.86,
    metalness: 0.1
  });
  const steelMat = new THREE.MeshStandardMaterial({
    color: 0x59636e,
    roughness: 0.42,
    metalness: 0.62
  });
  const wireMat = new THREE.MeshStandardMaterial({
    color: 0x8c949c,
    roughness: 0.34,
    metalness: 0.78
  });
  const bronzeMat = new THREE.MeshStandardMaterial({
    color: 0xb8893c,
    roughness: 0.3,
    metalness: 0.85
  });
  const whiteMat = new THREE.MeshStandardMaterial({
    color: 0xe9eef3,
    roughness: 0.42,
    metalness: 0.06
  });
  const bridgeGlassMat = new THREE.MeshStandardMaterial({
    color: 0x162e42,
    roughness: 0.14,
    metalness: 0.62,
    emissive: 0x0b1d2c,
    emissiveIntensity: 0.45
  });

  const ghostable = [paintMat, deckMat, elevatorMat, whiteMat, bridgeGlassMat, steelMat];
  for (const m of ghostable) m.userData.baseOpacity = 1;

  return {
    paintMat, deckMat, elevatorMat, steelMat, wireMat, bronzeMat, whiteMat, bridgeGlassMat,
    ghostable,
    navRed: new THREE.MeshBasicMaterial({ color: 0xff3b2a }),
    navGreen: new THREE.MeshBasicMaterial({ color: 0x2dff62 }),
    olsGreen: new THREE.MeshBasicMaterial({ color: 0x39ff74 }),
    olsRed: new THREE.MeshBasicMaterial({ color: 0xff3524 }),
    olsBall: new THREE.MeshBasicMaterial({ color: 0xffb52e }),
    deckLight: new THREE.MeshBasicMaterial({ color: 0xbfe6ff }),
    warmLight: new THREE.MeshBasicMaterial({ color: 0xfff1cc })
  };
}

export function createAircraftMaterials() {
  const bodyMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.48,
    metalness: 0.32
  });
  const canopyMat = new THREE.MeshStandardMaterial({
    color: 0x1b3f59,
    roughness: 0.1,
    metalness: 0.72,
    emissive: 0x081a28,
    emissiveIntensity: 0.35
  });
  const afterburnerMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.88,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  });
  const lightsMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  return { bodyMat, canopyMat, afterburnerMat, lightsMat };
}
