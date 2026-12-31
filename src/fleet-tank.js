import * as THREE from 'three';
import { chamferBox, extrudeProfileZY, loftRings, mergeColored } from './geometry-utils.js';

/**
 * Modern MBT model factory (shared template geometry + cheap per-instance rigs).
 *
 * Tank-local frame: +Z forward (front of hull & turret at yaw 0), +Y up, +X left/port, -X right/starboard.
 * Track contact bottom sits at local y = groundOffsetY (~ -0.55). To rest tracks on terrain at height h:
 *   root.position.y = h - groundOffsetY
 *
 * Articulation:
 * - root contains hullMesh and turretGroup (turretGroup origin = turret ring rotation axis).
 * - turretGroup contains turretMesh and barrelGroup (barrelGroup origin = mantlet / trunnion elevation pivot).
 * - barrelGroup contains barrelMesh and muzzleMarker (at exact muzzle tip (0, 0, barrelLength) in barrel local space).
 * - Barrel points along +Z when barrelGroup.rotation.x = 0.
 *   To ELEVATE the muzzle UP by elevationRad, set barrelGroup.rotation.x = -elevationRad
 *   (pitchSign = -1, also stored on barrelGroup.userData.pitchSign).
 *
 * Strict mesh budget: exactly 3 THREE.Mesh per instance (hull, turret, barrel), all sharing ONE
 * per-instance cloned MeshStandardMaterial (`bodyMat`, vertexColors: true). Geometries are built once
 * per team in createTankTemplate() via mergeColored and shared with `===` identity across instances.
 * setDestroyed(true) multiplies vertex colors by material.color = 0x3a3530 on this instance only;
 * setDestroyed(false) restores 0xffffff. Turret knock-out tilt is left to the caller.
 *
 * Pure Three.js only: no document / canvas usage, safe to import and run in Node.
 */

// Root-space layout constants (ground plane nominal at y = -0.55).
const NOMINAL_GROUND_Y = -0.55;
const HULL_ROOF_Y = 0.90;        // 1.45 m above track contact (-0.55 + 1.45 = 0.90)
const TURRET_RING_Y = 0.86;      // turret ring pivot height in root space
const TURRET_RING_Z = -0.55;     // turret ring pivot Z in root space
const TURRET_SHELL_TOP = 0.94;   // turret-local main roof height -> root y = 1.80 -> 2.35 m above ground
const TRUNNION_Y = 0.52;         // barrel elevation pivot in turretGroup local coords (root y = 1.38)
const TRUNNION_Z = 1.50;         // barrel elevation pivot Z in turretGroup local coords (root z = 0.95)
const BARREL_LENGTH = 5.25;      // trunnion pivot to muzzle tip along +Z (muzzle root z = 0.95 + 5.25 = 6.20)

const TRACK_CENTER_X = 1.42;
const TRACK_WIDTH = 0.62;
const ROAD_WHEEL_R = 0.34;
const ROAD_WHEEL_Y = -0.07;      // bottom at -0.41 (rests on inner track run)

// Palette definitions (sRGB hex -> converted to linear by THREE.Color inside mergeColored).
const PALETTES = {
  blue: {
    base: 0x4f6238,        // woodland green
    camoDark: 0x354429,    // dark olive camo patch
    camoBrown: 0x5d5238,   // brown camo patch
    skirtAccent: 0x3f4e2d,
    stripe: 0x3aa8ff,      // friendly blue recognition band
    rearStripe: 0x3aa8ff
  },
  red: {
    base: 0xb59a6b,        // desert tan
    camoDark: 0x967c52,    // darker tan camo patch
    camoBrown: 0x7c6544,   // brown camo patch
    skirtAccent: 0x8c744d,
    stripe: 0x967c52,      // muted skirt trim (red team uses bold red on turret & rear)
    rearStripe: 0xff4a3d   // clear red recognition band
  }
};

const COMMON_COL = {
  track: 0x26282a,
  trackCleat: 0x202225,
  wheelRubber: 0x232527,
  wheelHub: 0x5b5e58,
  sprocket: 0x3c3f41,
  darkSteel: 0x3a3e42,
  steel: 0x6f757b,
  brightSteel: 0x9aa2a8,
  gunmetal: 0x33373a,
  boreBlack: 0x0e0f11,
  glass: 0x1d3b4a,
  lens: 0xdce8d8,
  grille: 0x1f2224,
  tarp: 0x6c6852,
  tarpStrap: 0x3b392c,
  stowage: 0x6d6a56
};

// Fresh primitive factories: every part gets its own BufferGeometry (mergeColored disposes inputs).
function box(w, h, d) {
  return new THREE.BoxGeometry(w, h, d);
}

function cyl(rt, rb, h, seg = 12, open = false) {
  return new THREE.CylinderGeometry(rt, rb, h, seg, 1, open);
}

// Cylinder whose axis lies along Z, spanning z0..z1 (rFront at z1, rBack at z0).
// rotation.x = +PI/2 maps cylinder +Y axis onto +Z.
function zTube(rFront, rBack, z0, z1, seg = 14, open = false) {
  return {
    geo: cyl(rFront, rBack, z1 - z0, seg, open),
    rx: Math.PI / 2,
    y: 0,
    z: (z0 + z1) * 0.5,
    rFront
  };
}

function addZTube(parts, z0, z1, rFront, rBack, color, seg = 14, open = false, cx = 0, cy = 0) {
  const t = zTube(rFront, rBack, z0, z1, seg, open);
  parts.push({ geo: t.geo, color, x: cx, y: cy, z: t.z, rx: t.rx });
}

// Cylinder along X centered at (cx, cy, cz).
function addXTube(parts, cx, cy, cz, rFront, rBack, length, color, seg = 12, open = false) {
  parts.push({ geo: cyl(rFront, rBack, length, seg, open), color, x: cx, y: cy, z: cz, rz: Math.PI / 2 });
}

// Convex cross-section ring helper for loftRings: pts = [[x, z], ...] at height y.
function ringAt(pts, y) {
  return pts.map(([x, z]) => new THREE.Vector3(x, y, z));
}

// Irregular camo blotch lying on an upward/sloped surface (local +Y normal rotated by rx then spun by rz first).
function addCamoPatch(parts, x, y, z, rx, rz, radiusX, radiusZ, color, sides = 6) {
  parts.push({
    geo: cyl(1, 1, 1, sides),
    color,
    x, y, z, rx, rz,
    sx: radiusX, sy: 0.014, sz: radiusZ
  });
}

// ---------------------------------------------------------------------------
// HULL (includes tracks, wheels, skirts, ERA, stowage, camo -> ONE geometry/team)
// Hull geometry is built in root-local coordinates, so hullMesh sits at (0,0,0) on root.
// ---------------------------------------------------------------------------
function buildHullGeometry(team) {
  const P = PALETTES[team];
  const C = COMMON_COL;
  const parts = [];
  const G = NOMINAL_GROUND_Y;

  // --- Continuous track belts + bottom pads ---
  // C-shaped simple ring cross-section open by a 0.06 m gap at bottom center, filled by bottom pad box.
  const beltProfile = [
    [-0.03, -0.50], [-3.02, -0.50], [-3.44, -0.14], [-3.44, 0.22], [-3.02, 0.40],
    [3.02, 0.40], [3.44, 0.22], [3.44, -0.14], [3.02, -0.50], [0.03, -0.50],
    [0.03, -0.41], [2.96, -0.41], [3.34, -0.11], [3.34, 0.17], [2.98, 0.31],
    [-2.98, 0.31], [-3.34, 0.17], [-3.34, -0.11], [-2.96, -0.41], [-0.03, -0.41]
  ];

  // Slope segments for end-wrap tread cleats: [z0, y0, z1, z1y] along outer track contour.
  const rearWrapSegs = [
    [-3.02, -0.50, -3.44, -0.14],
    [-3.44, -0.14, -3.44, 0.22],
    [-3.44, 0.22, -3.02, 0.40]
  ];

  for (const side of [-1, 1]) {
    const cx = side * TRACK_CENTER_X;
    parts.push({ geo: extrudeProfileZY(beltProfile, TRACK_WIDTH, 0), color: C.track, x: cx, y: 0, z: 0 });
    // Bottom run filler strip (exact bottom at G = -0.55).
    parts.push({ geo: box(TRACK_WIDTH, 0.09, 0.56), color: C.track, x: cx, y: G + 0.045, z: 0 });

    // Bottom run tread cleats: bottoms flat on ground plane G.
    const bottomCleats = 28;
    for (let i = 0; i < bottomCleats; i++) {
      const z = -2.98 + (5.96 * i) / (bottomCleats - 1);
      parts.push({ geo: box(TRACK_WIDTH + 0.02, 0.05, 0.10), color: C.trackCleat, x: cx, y: G + 0.025, z });
    }
    // Top run tread cleats on outer face of belt (top outer y = 0.40).
    const topCleats = 24;
    for (let i = 0; i < topCleats; i++) {
      const z = -2.90 + (5.80 * i) / (topCleats - 1);
      parts.push({ geo: box(TRACK_WIDTH + 0.02, 0.045, 0.09), color: C.trackCleat, x: cx, y: 0.40 + 0.0225, z });
    }
    // End-wrap cleats around idler & drive sprocket arcs (both front and mirrored rear).
    // rearWrapSegs are ordered bottom -> top along the rear outer contour, so (-dy, dz) points outward.
    for (const mirror of [1, -1]) {
      for (const [z0, y0, z1, y1] of rearWrapSegs) {
        const n = 3;
        const dz = z1 - z0, dy = y1 - y0;
        const len = Math.hypot(dz, dy);
        const nzOut = -dy / len, nyOut = dz / len;
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) / n;
          const mz = (z0 + (z1 - z0) * t) * mirror;
          const my = y0 + (y1 - y0) * t;
          const cz = mz + nzOut * mirror * 0.022;
          const cy = my + nyOut * 0.022;
          // Local +Z of box maps to (0, -sin rx, cos rx): align with segment direction (dz*mirror, dy).
          const rx = Math.atan2(-dy, dz * mirror);
          parts.push({
            geo: box(TRACK_WIDTH + 0.02, 0.035, 0.10),
            color: C.trackCleat,
            x: cx, y: cy, z: cz, rx
          });
        }
      }
    }

    // 7 road wheels per side inside the open track loop, with rubber rim + hub cap.
    for (let i = 0; i < 7; i++) {
      const wz = -2.52 + i * 0.84;
      parts.push({ geo: cyl(ROAD_WHEEL_R, ROAD_WHEEL_R, 0.34, 14), color: C.wheelRubber, x: cx, y: ROAD_WHEEL_Y, z: wz, rz: Math.PI / 2 });
      parts.push({ geo: cyl(ROAD_WHEEL_R - 0.065, ROAD_WHEEL_R - 0.065, 0.355, 14), color: P.base, x: cx, y: ROAD_WHEEL_Y, z: wz, rz: Math.PI / 2 });
      // Outer hub cap facing outward from tank.
      parts.push({ geo: cyl(0.12, 0.14, 0.06, 10), color: C.wheelHub, x: cx + side * 0.19, y: ROAD_WHEEL_Y, z: wz, rz: side > 0 ? -Math.PI / 2 : Math.PI / 2 });
    }

    // Drive sprocket (rear) with teeth, and front idler wheel.
    const sprocketZ = -3.05, endY = -0.07;
    parts.push({ geo: cyl(0.34, 0.34, 0.30, 14), color: C.sprocket, x: cx, y: endY, z: sprocketZ, rz: Math.PI / 2 });
    parts.push({ geo: cyl(0.13, 0.13, 0.38, 10), color: P.camoDark, x: cx, y: endY, z: sprocketZ, rz: Math.PI / 2 });
    for (let t = 0; t < 10; t++) {
      const a = (t / 10) * Math.PI * 2;
      parts.push({
        geo: box(0.32, 0.06, 0.07),
        color: C.sprocket,
        x: cx, y: endY + Math.cos(a) * 0.35, z: sprocketZ + Math.sin(a) * 0.35,
        rx: a
      });
    }
    const idlerZ = 3.05;
    parts.push({ geo: cyl(0.33, 0.33, 0.30, 14), color: C.wheelRubber, x: cx, y: endY, z: idlerZ, rz: Math.PI / 2 });
    parts.push({ geo: cyl(0.25, 0.25, 0.33, 14), color: P.base, x: cx, y: endY, z: idlerZ, rz: Math.PI / 2 });
    parts.push({ geo: cyl(0.11, 0.11, 0.38, 10), color: C.wheelHub, x: cx, y: endY, z: idlerZ, rz: Math.PI / 2 });
  }

  // --- Lower hull tub & upper sloped hull ---
  parts.push({ geo: chamferBox(2.06, 5.5, 2.44, 6.1, 0.46, 0.04), color: P.camoDark, x: 0, y: -0.32, z: -0.05 });

  const hullProfile = [
    [-3.32, 0.10], [3.05, 0.10], [3.58, 0.28], [3.58, 0.34],
    [1.95, HULL_ROOF_Y], [-2.85, HULL_ROOF_Y], [-3.48, 0.62]
  ];
  parts.push({ geo: extrudeProfileZY(hullProfile, 2.62, 0.025), color: P.base, x: 0, y: 0, z: 0 });

  // Sponson ledges over tracks (close gap between hull side |x|=1.31 and outer skirt |x|=1.775).
  for (const side of [-1, 1]) {
    parts.push({ geo: box(0.50, 0.04, 6.90), color: P.base, x: side * 1.525, y: 0.88, z: -0.05 });
    // Front & rear rubber mudflaps.
    parts.push({ geo: box(0.48, 0.26, 0.04), color: C.track, x: side * 1.53, y: 0.34, z: 3.53, rx: 0.3 });
    parts.push({ geo: box(0.48, 0.24, 0.04), color: C.track, x: side * 1.53, y: 0.34, z: -3.50, rx: -0.28 });
  }

  // --- Side armored skirts: 4 panels per side with seams, top rail & accent/recognition strips ---
  for (const side of [-1, 1]) {
    // Continuous top mounting rail above panels.
    parts.push({ geo: box(0.07, 0.06, 6.92), color: P.camoDark, x: side * 1.74, y: 0.85, z: -0.05 });
    for (let i = 0; i < 4; i++) {
      const pz = -2.55 + i * 1.70;
      parts.push({ geo: chamferBox(0.06, 1.62, 0.06, 1.62, 0.74, 0.012), color: P.base, x: side * 1.745, y: 0.11, z: pz });
      // Horizontal accent strip on skirt panel.
      parts.push({ geo: box(0.018, 0.10, 1.50), color: P.skirtAccent, x: side * 1.779, y: 0.24, z: pz });
      // Team recognition stripe (bold blue on blue team; camo trim on red skirts — red band on turret/rear).
      parts.push({ geo: box(0.018, 0.10, 1.50), color: P.stripe, x: side * 1.779, y: 0.64, z: pz });
      // Skirt hinge tabs on top edge (2 per panel).
      for (const hz of [-0.52, 0.52]) {
        parts.push({ geo: box(0.05, 0.08, 0.10), color: P.camoDark, x: side * 1.76, y: 0.80, z: pz + hz });
      }
    }
    // Sloped front skirt corner flap.
    parts.push({ geo: box(0.05, 0.62, 0.42), color: P.base, x: side * 1.72, y: 0.50, z: 3.44, ry: -side * 0.32 });
  }

  // --- Front ERA reactive armor blocks on glacis (2 rows x 8 blocks) ---
  // Glacis line from (z=1.95, y=0.90) down-forward to (z=3.58, y=0.34).
  const glacisAlpha = Math.atan2(HULL_ROOF_Y - 0.34, 3.58 - 1.95);
  for (const t of [0.28, 0.64]) {
    const gz = 1.95 + t * 1.63;
    const gy = HULL_ROOF_Y - t * (HULL_ROOF_Y - 0.34);
    for (let col = 0; col < 8; col++) {
      const gx = -1.12 + col * 0.32;
      parts.push({ geo: chamferBox(0.29, 0.46, 0.27, 0.43, 0.13, 0.012), color: col % 3 === 0 ? P.camoDark : P.base, x: gx, y: gy, z: gz, rx: glacisAlpha });
    }
  }

  // Driver periscope cluster on glacis top behind ERA.
  parts.push({ geo: box(0.46, 0.08, 0.18), color: P.camoDark, x: 0.0, y: 0.90, z: 1.80 });
  for (const px of [-0.14, 0, 0.14]) {
    parts.push({ geo: box(0.11, 0.05, 0.02), color: C.glass, x: px, y: 0.93, z: 1.89 });
  }

  // --- Rear engine deck louvers, exhaust box, stowage, fuel drums, tow gear, lights ---
  // Recessed engine grille panel + angled louver slats on rear roof (z in [-2.8, -1.25]).
  parts.push({ geo: box(1.70, 0.03, 1.45), color: C.grille, x: 0, y: HULL_ROOF_Y, z: -2.02 });
  for (let i = 0; i < 10; i++) {
    parts.push({ geo: box(1.62, 0.035, 0.065), color: P.camoDark, x: 0, y: HULL_ROOF_Y + 0.025, z: -2.66 + i * 0.142, rx: 0.35 });
  }
  // Rear exhaust box & grille face.
  parts.push({ geo: chamferBox(2.10, 0.28, 2.10, 0.24, 0.34, 0.02), color: P.camoDark, x: 0, y: 0.30, z: -3.30 });
  parts.push({ geo: box(1.90, 0.24, 0.03), color: C.grille, x: 0, y: 0.38, z: -3.445 });
  // Rear bumper bar + rear team recognition band (bold blue on blue, red on red) + tow hooks.
  parts.push({ geo: box(2.50, 0.16, 0.10), color: P.camoDark, x: 0, y: 0.18, z: -3.43 });
  parts.push({ geo: box(1.80, 0.09, 0.02), color: P.rearStripe, x: 0, y: 0.20, z: -3.485 });

  for (const side of [-1, 1]) {
    // External fuel drums at rear corners (axis along X).
    addXTube(parts, side * 0.95, 0.62, -3.42, 0.22, 0.22, 0.88, P.camoBrown, 12);
    addXTube(parts, side * 0.95, 0.62, -3.42, 0.225, 0.225, 0.06, C.darkSteel, 12);
    // Rear stowage boxes on fender corners.
    parts.push({ geo: chamferBox(0.42, 0.68, 0.40, 0.64, 0.32, 0.02), color: P.camoBrown, x: side * 1.52, y: 0.90, z: -2.75 });
    // Side stowage boxes on front fenders.
    parts.push({ geo: chamferBox(0.40, 0.62, 0.38, 0.58, 0.26, 0.02), color: P.camoDark, x: side * 1.52, y: 0.90, z: 1.65 });
    // Tow hooks front & rear.
    parts.push({ geo: box(0.11, 0.13, 0.14), color: C.darkSteel, x: side * 0.95, y: 0.22, z: 3.58 });
    parts.push({ geo: box(0.11, 0.12, 0.12), color: C.darkSteel, x: side * 0.78, y: 0.22, z: -3.47 });
    // Headlight housing + lens + protective brow bar.
    parts.push({ geo: cyl(0.085, 0.085, 0.15, 10), color: P.camoDark, x: side * 1.16, y: 0.62, z: 3.40, rx: Math.PI / 2 });
    parts.push({ geo: new THREE.CircleGeometry(0.07, 10), color: C.lens, x: side * 1.16, y: 0.62, z: 3.477 });
    parts.push({ geo: box(0.20, 0.025, 0.20), color: C.darkSteel, x: side * 1.16, y: 0.72, z: 3.42 });
    // Tow cable along sponson top rail.
    parts.push({ geo: cyl(0.022, 0.022, 4.2, 6), color: C.darkSteel, x: side * 1.56, y: 0.925, z: -0.3, rx: Math.PI / 2 });
  }

  // --- Woodland / desert camo blotches on roof, glacis, sponsons ---
  addCamoPatch(parts, -0.62, HULL_ROOF_Y, 0.55, 0, 0.4, 0.55, 0.34, P.camoDark, 7);
  addCamoPatch(parts, 0.68, HULL_ROOF_Y, 0.20, 0, -0.7, 0.48, 0.30, P.camoBrown, 6);
  addCamoPatch(parts, -0.55, HULL_ROOF_Y, -0.75, 0, 1.1, 0.42, 0.28, P.camoBrown, 6);
  addCamoPatch(parts, 0.62, HULL_ROOF_Y, -0.95, 0, 0.2, 0.46, 0.30, P.camoDark, 7);
  addCamoPatch(parts, 0.0, HULL_ROOF_Y, 1.30, 0, -0.4, 0.52, 0.24, P.camoDark, 6);
  // Glacis camo blotches between/around ERA (placed just above block tops where visible, and nose area).
  addCamoPatch(parts, -0.95, HULL_ROOF_Y - 0.86 * (HULL_ROOF_Y - 0.34) + 0.145, 1.95 + 0.86 * 1.63, glacisAlpha, 0.5, 0.32, 0.18, P.camoBrown, 6);
  addCamoPatch(parts, 0.98, HULL_ROOF_Y - 0.84 * (HULL_ROOF_Y - 0.34) + 0.145, 1.95 + 0.84 * 1.63, glacisAlpha, -0.3, 0.30, 0.18, P.camoDark, 6);
  for (const side of [-1, 1]) {
    addCamoPatch(parts, side * 1.50, 0.90, 0.35, 0, 0.6, 0.20, 0.62, P.camoBrown, 6);
    addCamoPatch(parts, side * 1.50, 0.90, -1.15, 0, -0.5, 0.20, 0.55, P.camoDark, 6);
  }

  const geo = mergeColored(parts);
  geo.computeBoundingBox();
  return geo;
}

// ---------------------------------------------------------------------------
// TURRET (origin at turret ring pivot (0,0,0); rotates about local +Y)
// ---------------------------------------------------------------------------
function buildTurretGeometry(team) {
  const P = PALETTES[team];
  const C = COMMON_COL;
  const parts = [];

  // Ring collar.
  parts.push({ geo: cyl(1.04, 1.08, 0.12, 24), color: P.camoDark, x: 0, y: 0.04, z: 0 });

  // Main angular composite turret shell: strong taper wBot 2.68 -> wTop 1.92.
  parts.push({ geo: chamferBox(2.68, 3.85, 1.92, 2.85, 0.88, 0.07), color: P.base, x: 0, y: 0.06, z: -0.20 });

  // Modern wedge composite cheek armor modules (lofted skewed hexagonal-ish rings, mirrored).
  const cheekBotXZ = [
    [-0.28, 2.36], [-0.88, 2.08], [-1.38, 1.52], [-1.38, 0.02], [-1.05, -0.08], [-0.34, -0.08]
  ];
  const cheekTopXZ = [
    [-0.30, 2.08], [-0.78, 1.82], [-1.06, 1.36], [-1.04, 0.08], [-0.82, 0.0], [-0.34, 0.0]
  ];
  for (const side of [-1, 1]) {
    const b = cheekBotXZ.map(([x, z]) => [x * -side, z]);
    const t = cheekTopXZ.map(([x, z]) => [x * -side, z]);
    parts.push({ geo: loftRings([ringAt(b, 0.08), ringAt(t, TURRET_SHELL_TOP - 0.02)], 12), color: P.base });
    // Cheek outer add-on composite armor panel (thin tilted plate on sloped cheek outer face).
    parts.push({
      geo: box(0.03, 0.52, 1.05),
      color: P.camoDark,
      x: side * 1.19, y: 0.50, z: 1.10,
      ry: side * 0.52, rz: side * -0.36
    });
    // Small ERA blocks row on cheek side.
    for (let k = 0; k < 3; k++) {
      parts.push({
        geo: chamferBox(0.10, 0.26, 0.10, 0.24, 0.22, 0.01),
        color: P.camoBrown,
        x: side * (1.26 - k * 0.09), y: 0.48, z: 1.36 - k * 0.30,
        ry: side * 0.55, rz: -side * 1.35
      });
    }
  }

  // Mantlet block at gun pivot (centered vertically on trunnion y = 0.52, front face around z ~ 1.86).
  parts.push({ geo: chamferBox(0.92, 0.78, 0.80, 0.72, 0.54, 0.04), color: P.camoDark, x: 0, y: TRUNNION_Y - 0.27, z: 1.50 });

  // Coaxial MG housing & barrel stub (right of mantlet, -X or +X — place on -X starboard side).
  parts.push({ geo: box(0.18, 0.16, 0.36), color: P.camoDark, x: -0.32, y: 0.60, z: 1.80 });
  parts.push({ geo: cyl(0.022, 0.022, 0.42, 6), color: C.gunmetal, x: -0.32, y: 0.60, z: 2.14, rx: Math.PI / 2 });

  // Commander cupola with hatch & periscopes (starboard rear-left placement: x = -0.58).
  const cupX = -0.58, cupZ = -0.45;
  parts.push({ geo: cyl(0.38, 0.40, 0.18, 16), color: P.base, x: cupX, y: TURRET_SHELL_TOP + 0.09, z: cupZ });
  parts.push({ geo: cyl(0.36, 0.36, 0.05, 16), color: P.camoDark, x: cupX, y: TURRET_SHELL_TOP + 0.205, z: cupZ });
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const px = cupX + Math.sin(a) * 0.33, pz = cupZ + Math.cos(a) * 0.33;
    parts.push({ geo: box(0.11, 0.08, 0.08), color: P.camoDark, x: px, y: TURRET_SHELL_TOP + 0.22, z: pz, ry: a });
    parts.push({ geo: box(0.09, 0.045, 0.02), color: C.glass, x: cupX + Math.sin(a) * 0.372, y: TURRET_SHELL_TOP + 0.22, z: cupZ + Math.cos(a) * 0.372, ry: a });
  }

  // Gunner primary sight box with armored hood & glass lens (port side x = +0.62).
  const sightX = 0.62, sightZ = 0.42;
  parts.push({ geo: chamferBox(0.42, 0.46, 0.38, 0.42, 0.30, 0.02), color: P.camoDark, x: sightX, y: TURRET_SHELL_TOP, z: sightZ });
  parts.push({ geo: box(0.28, 0.17, 0.025), color: C.glass, x: sightX, y: TURRET_SHELL_TOP + 0.15, z: sightZ + 0.215 });
  parts.push({ geo: box(0.38, 0.04, 0.18), color: P.base, x: sightX, y: TURRET_SHELL_TOP + 0.31, z: sightZ + 0.14 });

  // Panoramic sight (tall cylindrical base + rotating head with glass window, port-front x = -0.58, z = 0.55).
  const panX = -0.58, panZ = 0.55;
  parts.push({ geo: cyl(0.14, 0.16, 0.20, 12), color: P.base, x: panX, y: TURRET_SHELL_TOP + 0.10, z: panZ });
  parts.push({ geo: box(0.28, 0.24, 0.26), color: P.camoDark, x: panX, y: TURRET_SHELL_TOP + 0.30, z: panZ });
  parts.push({ geo: box(0.20, 0.12, 0.02), color: C.glass, x: panX, y: TURRET_SHELL_TOP + 0.31, z: panZ + 0.135 });

  // Smoke grenade launcher clusters: 2 rows x 3 angled tubes per turret side + brackets.
  for (const side of [-1, 1]) {
    for (let row = 0; row < 2; row++) {
      const ty = 0.38 + row * 0.13;
      const halfW = 1.34 - ((TURRET_SHELL_TOP - 0.06) > 0 ? (1.34 - 0.96) * ((ty - 0.06) / (TURRET_SHELL_TOP - 0.06)) : 0);
      parts.push({
        geo: box(0.08, 0.07, 0.58),
        color: C.darkSteel,
        x: side * (halfW + 0.01), y: ty - 0.05, z: 0.24,
        rz: side * -0.40
      });
      for (let col = 0; col < 3; col++) {
        const tz = 0.04 + col * 0.20;
        parts.push({
          geo: cyl(0.056, 0.052, 0.28, 8),
          color: row === 0 ? C.darkSteel : P.camoDark,
          x: side * (halfW + 0.10), y: ty + 0.05, z: tz,
          rz: -side * 0.95, ry: -side * 0.45
        });
      }
    }
  }

  // Rear bustle rack with stowage boxes & rolled tarps.
  const rackY = 0.58, rackZ = -2.22;
  parts.push({ geo: box(2.02, 0.04, 1.16), color: P.camoDark, x: 0, y: rackY, z: rackZ });
  // Rack perimeter rails & posts.
  for (const side of [-1, 1]) {
    parts.push({ geo: box(0.035, 0.035, 1.16), color: C.darkSteel, x: side * 1.0, y: rackY + 0.30, z: rackZ });
    for (const pz of [-2.78, -2.22, -1.66]) {
      parts.push({ geo: box(0.035, 0.30, 0.035), color: C.darkSteel, x: side * 1.0, y: rackY + 0.15, z: pz });
    }
  }
  parts.push({ geo: box(2.04, 0.035, 0.035), color: C.darkSteel, x: 0, y: rackY + 0.30, z: -2.80 });
  // Stowage boxes & duffel on bustle rack.
  parts.push({ geo: chamferBox(0.56, 0.72, 0.54, 0.70, 0.28, 0.02), color: P.camoBrown, x: -0.62, y: rackY + 0.02, z: rackZ });
  parts.push({ geo: chamferBox(0.56, 0.72, 0.54, 0.70, 0.28, 0.02), color: P.camoDark, x: 0.0, y: rackY + 0.02, z: rackZ });
  parts.push({ geo: chamferBox(0.56, 0.72, 0.54, 0.70, 0.28, 0.02), color: P.base, x: 0.62, y: rackY + 0.02, z: rackZ });
  // Red team extra bold rear recognition band across bustle rear rail (blue also gets clear blue rear band).
  parts.push({ geo: box(1.92, 0.11, 0.025), color: P.rearStripe, x: 0, y: rackY + 0.16, z: -2.815 });
  // Rolled tarps on top of stowage with straps.
  addXTube(parts, 0, rackY + 0.40, -1.88, 0.12, 0.12, 1.72, C.tarp, 10);
  for (const sx of [-0.55, 0, 0.55]) {
    parts.push({ geo: box(0.05, 0.25, 0.26), color: C.tarpStrap, x: sx, y: rackY + 0.40, z: -1.88 });
  }

  // Turret side recognition stripes following sloped turret sides (slope angle from vertical ~ 0.407 rad).
  const sideTilt = Math.atan2(1.34 - 0.96, TURRET_SHELL_TOP - 0.06);
  for (const side of [-1, 1]) {
    parts.push({
      geo: box(0.028, 0.12, 1.70),
      color: P.stripe,
      x: side * (1.115 + 0.016), y: 0.58, z: -0.30,
      rz: -side * sideTilt
    });
  }
  // Bold 0.45 m wide team recognition stripe on turret roof (high command view readability).
  parts.push({ geo: box(0.45, 0.016, 1.55), color: P.stripe, x: 0.11, y: TURRET_SHELL_TOP, z: -0.62 });

  // Antenna bases & rods (~1.8 m tall thin rods, 5 radial segments) on rear turret roof.
  for (const side of [-1, 1]) {
    const ax = side * 0.80, az = -1.28;
    parts.push({ geo: cyl(0.055, 0.065, 0.15, 8), color: C.darkSteel, x: ax, y: TURRET_SHELL_TOP + 0.075, z: az });
    parts.push({ geo: cyl(0.008, 0.017, 1.80, 5), color: C.gunmetal, x: ax, y: TURRET_SHELL_TOP + 0.15 + 0.90, z: az });
  }

  // Turret camo patches on main roof & cheek tops.
  addCamoPatch(parts, -0.05, TURRET_SHELL_TOP, 0.62, 0, 0.5, 0.30, 0.36, P.camoDark, 6);
  addCamoPatch(parts, -0.25, TURRET_SHELL_TOP, -1.25, 0, -0.8, 0.36, 0.24, P.camoBrown, 6);
  addCamoPatch(parts, 0.45, TURRET_SHELL_TOP, -0.45, 0, 0.9, 0.22, 0.38, P.camoBrown, 6);
  addCamoPatch(parts, 0.58, TURRET_SHELL_TOP, -1.30, 0, 0.3, 0.24, 0.20, P.camoDark, 6);
  for (const side of [-1, 1]) {
    addCamoPatch(parts, side * 0.68, TURRET_SHELL_TOP - 0.018, 1.18, 0, side * 0.4, 0.24, 0.26, P.camoBrown, 6);
    addCamoPatch(parts, side * 1.16, 0.66, 1.28, 0, 0, 0.22, 0.24, P.camoDark, 6);
  }

  const geo = mergeColored(parts);
  geo.computeBoundingBox();
  return geo;
}

// ---------------------------------------------------------------------------
// BARREL (origin at trunnion elevation pivot; points along +Z; muzzle at (0,0,L))
// ---------------------------------------------------------------------------
function buildBarrelGeometry(team) {
  const P = PALETTES[team];
  const C = COMMON_COL;
  const parts = [];
  const L = BARREL_LENGTH;

  // Breech / trunnion collar inside mantlet.
  addZTube(parts, -0.44, 0.26, 0.185, 0.20, C.darkSteel, 14);
  // Thermal sleeve collar emerging from mantlet face (mantlet front at barrel-local z ~ 0.44).
  addZTube(parts, 0.24, 0.58, 0.162, 0.168, P.camoDark, 14);
  addZTube(parts, 0.56, 0.64, 0.134, 0.134, C.darkSteel, 14);

  // Main tube thermal sleeve section 1 (camo painted).
  addZTube(parts, 0.64, 1.62, 0.122, 0.128, P.base, 14);
  addZTube(parts, 1.62, 1.70, 0.130, 0.130, P.camoDark, 14); // sleeve ring clamp
  // Section 2.
  addZTube(parts, 1.70, 2.26, 0.114, 0.121, P.base, 14);
  // Muzzle-reference style thin painted band before evacuator (breaks up camo tube).
  addZTube(parts, 2.20, 2.28, 0.120, 0.120, P.camoBrown, 14);

  // Bore evacuator (fume extractor) bulge mid-barrel: tapered ends + fat drum + clamp bands.
  addZTube(parts, 2.26, 2.42, 0.184, 0.114, P.base, 14);
  addZTube(parts, 2.42, 2.96, 0.184, 0.184, P.base, 14);
  addZTube(parts, 2.96, 3.12, 0.114, 0.184, P.base, 14);
  addZTube(parts, 2.46, 2.54, 0.190, 0.190, C.darkSteel, 14);
  addZTube(parts, 2.84, 2.92, 0.190, 0.190, C.darkSteel, 14);

  // Thermal sleeve section 3 with seam rings.
  addZTube(parts, 3.12, 4.28, 0.108, 0.114, P.base, 14);
  addZTube(parts, 3.64, 3.71, 0.117, 0.117, P.camoDark, 14);
  addZTube(parts, 4.22, 4.30, 0.115, 0.115, C.darkSteel, 14);

  // Bare forward tube + reference band + muzzle collar (open-ended lip ring).
  addZTube(parts, 4.30, L - 0.30, 0.101, 0.106, C.gunmetal, 14);
  addZTube(parts, L - 0.30, L - 0.19, 0.114, 0.114, C.brightSteel, 14); // muzzle reference band
  addZTube(parts, L - 0.19, L - 0.14, 0.118, 0.118, C.gunmetal, 14);
  addZTube(parts, L - 0.14, L, 0.107, 0.109, C.gunmetal, 14, true);     // open muzzle lip (no front cap)

  // Muzzle front annulus ring (faces +Z natively in XY plane) + full-backing recessed dark bore disc.
  parts.push({ geo: new THREE.RingGeometry(0.086, 0.108, 14), color: C.gunmetal, x: 0, y: 0, z: L });
  parts.push({ geo: new THREE.CircleGeometry(0.109, 14), color: C.boreBlack, x: 0, y: 0, z: L - 0.05 });

  const geo = mergeColored(parts);
  geo.computeBoundingBox();
  return geo;
}

/**
 * Build shared geometries and shared materials ONCE.
 * Returned template is reused by spawnTankInstance(template, team) for every tank.
 */
export function createTankTemplate() {
  const geometriesByTeam = {};
  for (const team of ['blue', 'red']) {
    geometriesByTeam[team] = {
      hull: buildHullGeometry(team),
      turret: buildTurretGeometry(team),
      barrel: buildBarrelGeometry(team)
    };
  }

  const bodyMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.22
  });
  bodyMat.name = 'tankBodyShared';

  const blueHullBox = geometriesByTeam.blue.hull.boundingBox;
  const groundOffsetY = blueHullBox.min.y;
  const hullLength = blueHullBox.max.z - blueHullBox.min.z;
  const width = blueHullBox.max.x - blueHullBox.min.x;
  const muzzleZ = TURRET_RING_Z + TRUNNION_Z + BARREL_LENGTH; // root-local muzzle tip Z at neutral pose

  const dims = {
    length: Number((muzzleZ - blueHullBox.min.z).toFixed(4)),          // overall gun-forward length (~10 m)
    hullLength: Number(hullLength.toFixed(4)),                         // hull length incl. fenders (~7.15 m)
    width: Number(width.toFixed(4)),                                   // overall hull/skirt width (~3.58 m)
    height: Number((TURRET_RING_Y + TURRET_SHELL_TOP - groundOffsetY).toFixed(4)), // 2.35 m turret roof above ground
    turretHeight: Number((TURRET_SHELL_TOP - 0.06).toFixed(4)),                    // turret shell height above ring
    muzzleZ: Number(muzzleZ.toFixed(4)),                               // muzzle tip Z in root space at neutral pose
    muzzleForwardFromTurret: Number((TRUNNION_Z + BARREL_LENGTH).toFixed(4)),      // muzzle reach ahead of turret pivot
    hullRoofAboveGround: Number((HULL_ROOF_Y - groundOffsetY).toFixed(4)),
    turretRoofAboveGround: Number((TURRET_RING_Y + TURRET_SHELL_TOP - groundOffsetY).toFixed(4)),
    turretRingY: TURRET_RING_Y,
    turretRingZ: TURRET_RING_Z,
    barrelLength: BARREL_LENGTH
  };

  return {
    geometriesByTeam,
    bodyMat,
    materials: { body: bodyMat },
    groundOffsetY,
    dims,
    turretRingY: TURRET_RING_Y,
    turretRingZ: TURRET_RING_Z,
    barrelLength: BARREL_LENGTH,
    pitchSign: -1
  };
}

/**
 * Spawn a lightweight tank instance sharing template geometries.
 * Returns { root, turretGroup, barrelGroup, muzzleMarker, groundOffsetY, dims, bodyMeshes, setDestroyed, ... }.
 */
export function spawnTankInstance(template, team = 'blue') {
  const teamGeos = template.geometriesByTeam[team];
  if (!teamGeos) {
    throw new Error(`Unknown tank team "${team}" (expected 'blue' or 'red')`);
  }

  // ONE cloned body material per tank, shared by that tank's hull, turret and barrel meshes.
  const bodyMat = template.bodyMat.clone();
  bodyMat.color.setHex(0xffffff);

  const root = new THREE.Group();
  root.name = `tank-${team}`;

  const hullMesh = new THREE.Mesh(teamGeos.hull, bodyMat);
  hullMesh.name = 'hull';
  hullMesh.castShadow = true;
  hullMesh.receiveShadow = true;
  root.add(hullMesh);

  const turretGroup = new THREE.Group();
  turretGroup.name = 'turret';
  turretGroup.position.set(0, TURRET_RING_Y, TURRET_RING_Z);
  root.add(turretGroup);

  const turretMesh = new THREE.Mesh(teamGeos.turret, bodyMat);
  turretMesh.name = 'turretMesh';
  turretMesh.castShadow = true;
  turretMesh.receiveShadow = true;
  turretGroup.add(turretMesh);

  const barrelGroup = new THREE.Group();
  barrelGroup.name = 'barrel';
  barrelGroup.position.set(0, TRUNNION_Y, TRUNNION_Z);
  barrelGroup.userData.pitchSign = -1; // set barrelGroup.rotation.x = -elevationRad to elevate muzzle up
  turretGroup.add(barrelGroup);

  const barrelMesh = new THREE.Mesh(teamGeos.barrel, bodyMat);
  barrelMesh.name = 'barrelMesh';
  barrelMesh.castShadow = true;
  barrelMesh.receiveShadow = true;
  barrelGroup.add(barrelMesh);

  const muzzleMarker = new THREE.Object3D();
  muzzleMarker.name = 'muzzle';
  muzzleMarker.position.set(0, 0, BARREL_LENGTH);
  barrelGroup.add(muzzleMarker);

  let destroyed = false;
  function setDestroyed(wrecked) {
    const next = Boolean(wrecked);
    if (next === destroyed) return;
    destroyed = next;
    bodyMat.color.setHex(destroyed ? 0x3a3530 : 0xffffff);
  }

  return {
    root,
    turretGroup,
    barrelGroup,
    muzzleMarker,
    groundOffsetY: template.groundOffsetY,
    dims: { ...template.dims },
    bodyMeshes: [hullMesh, turretMesh, barrelMesh],
    setDestroyed,
    // Extra convenience references (same rig objects, non-breaking additions).
    team,
    bodyMat,
    hullMesh,
    turretMesh,
    barrelMesh,
    pitchSign: -1
  };
}
