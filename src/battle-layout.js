import { terrainHeight, isTankLand, coastLineX, PLATEAUS } from './terrain-math.js';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function findDrySpot(x, z, minH = 3.0, maxR = 120) {
  if (terrainHeight(x, z) >= minH) return { x, z };
  for (let r = 8; r <= maxR; r += 8) {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
      const nx = x + Math.cos(a) * r, nz = z + Math.sin(a) * r;
      if (terrainHeight(nx, nz) >= minH) return { x: nx, z: nz };
    }
  }
  return { x, z };
}

export function findNearestTankLand(x, z, occupied = [], minSep = 16, maxR = 140) {
  const ok = (px, pz) => {
    if (!isTankLand(px, pz)) return false;
    for (const o of occupied) {
      if ((o.x - px) * (o.x - px) + (o.z - pz) * (o.z - pz) < minSep * minSep) return false;
    }
    return true;
  };
  if (ok(x, z)) return { x, z };
  for (let r = 6; r <= maxR; r += 6) {
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 12) {
      const nx = x + Math.cos(a) * r, nz = z + Math.sin(a) * r;
      if (ok(nx, nz)) return { x: nx, z: nz };
    }
  }
  return { x, z: z };
}

const STRUCT_DEF = [
  // Blue coastal base
  { team: 'blue', kind: 'hq', name: '蓝军基地指挥部', x: -455, z: 280, w: 24, d: 18, h: 9, hp: 340, radius: 14 },
  { team: 'blue', kind: 'hangar', name: '蓝军装甲车库 A', x: -495, z: 230, w: 24, d: 19, h: 10, hp: 250, radius: 13 },
  { team: 'blue', kind: 'hangar', name: '蓝军装甲车库 B', x: -495, z: 330, w: 24, d: 19, h: 10, hp: 250, radius: 13 },
  { team: 'blue', kind: 'fuel', name: '蓝军油料库', x: -395, z: 342, w: 11, d: 11, h: 8, hp: 120, radius: 7 },
  { team: 'blue', kind: 'fuel', name: '蓝军油料库', x: -378, z: 342, w: 11, d: 11, h: 8, hp: 120, radius: 7 },
  { team: 'blue', kind: 'fuel', name: '蓝军弹药库', x: -395, z: 325, w: 11, d: 11, h: 8, hp: 120, radius: 7 },
  { team: 'blue', kind: 'radar', name: '蓝军警戒雷达', x: -372, z: 232, w: 12, d: 12, h: 17, hp: 160, radius: 8 },
  { team: 'blue', kind: 'aa', name: '蓝军防空导弹阵地 1', x: -362, z: 348, w: 13, d: 13, h: 7, hp: 115, radius: 8 },
  { team: 'blue', kind: 'aa', name: '蓝军防空导弹阵地 2', x: -262, z: 168, w: 13, d: 13, h: 7, hp: 115, radius: 8 },
  { team: 'blue', kind: 'aa', name: '蓝军防空导弹阵地 3', x: -388, z: 95, w: 13, d: 13, h: 7, hp: 115, radius: 8 },
  // Red armor staging base
  { team: 'red', kind: 'hq', name: '红军前进指挥所', x: -430, z: -365, w: 24, d: 18, h: 9, hp: 340, radius: 14 },
  { team: 'red', kind: 'hangar', name: '红军重装甲库 1', x: -475, z: -405, w: 25, d: 20, h: 10, hp: 260, radius: 13 },
  { team: 'red', kind: 'hangar', name: '红军重装甲库 2', x: -475, z: -320, w: 25, d: 20, h: 10, hp: 260, radius: 13 },
  { team: 'red', kind: 'hangar', name: '红军维修厂房', x: -385, z: -422, w: 22, d: 18, h: 9, hp: 240, radius: 12 },
  { team: 'red', kind: 'fuel', name: '红军弹药堆场', x: -360, z: -342, w: 12, d: 12, h: 7, hp: 110, radius: 7 },
  { team: 'red', kind: 'fuel', name: '红军燃油储罐', x: -344, z: -342, w: 12, d: 12, h: 8, hp: 110, radius: 7 },
  { team: 'red', kind: 'fuel', name: '红军燃油储罐', x: -352, z: -326, w: 12, d: 12, h: 8, hp: 110, radius: 7 },
  { team: 'red', kind: 'radar', name: '红军战场雷达', x: -468, z: -362, w: 12, d: 12, h: 18, hp: 160, radius: 8 },
  // Red air defense & coastal defense line (high value SEAD targets)
  { team: 'red', kind: 'aa', name: '红军防空导弹阵地 1', x: -282, z: -225, w: 13, d: 13, h: 7, hp: 115, radius: 8 },
  { team: 'red', kind: 'aa', name: '红军防空导弹阵地 2', x: -268, z: -18, w: 13, d: 13, h: 7, hp: 115, radius: 8 },
  { team: 'red', kind: 'aa', name: '红军近防高炮阵地 3', x: -305, z: 165, w: 13, d: 13, h: 7, hp: 115, radius: 8 },
  { team: 'red', kind: 'bunker', name: '海岸永备工事 1', x: coastLineX(-560) - 48, z: -560, w: 15, d: 13, h: 5.2, hp: 230, radius: 10 },
  { team: 'red', kind: 'bunker', name: '海岸永备工事 2', x: coastLineX(-120) - 46, z: -120, w: 15, d: 13, h: 5.2, hp: 230, radius: 10 },
  { team: 'red', kind: 'bunker', name: '海岸永备工事 3', x: coastLineX(470) - 48, z: 470, w: 15, d: 13, h: 5.2, hp: 230, radius: 10 }
];

export function createInitialStructures() {
  const out = [];
  STRUCT_DEF.forEach((s, i) => {
    const p = findDrySpot(s.x, s.z, 3.2, 90);
    out.push({
      ...s,
      id: `S${i + 1}`,
      x: p.x,
      z: p.z,
      y: terrainHeight(p.x, p.z),
      maxHp: s.hp,
      alive: true,
      deathTime: -1,
      lastDamagedBy: null
    });
  });
  return out;
}

// Tank formations: 16 blue, 20 red initial
const TANK_SQUADS = [
  { team: 'blue', label: '蓝·近卫一排', cx: -432, cz: 252, n: 4, heading: 0.5 },
  { team: 'blue', label: '蓝·滨海前哨', cx: -318, cz: 212, n: 4, heading: 1.3 },
  { team: 'blue', label: '蓝·谷地驻防', cx: -372, cz: 48, n: 4, heading: 0.0 },
  { team: 'blue', label: '蓝·谷地南翼', cx: -340, cz: -52, n: 4, heading: 3.14 },
  { team: 'red', label: '红·第1装甲连', cx: -392, cz: -305, n: 4, heading: 2.6 },
  { team: 'red', label: '红·第2装甲连', cx: -345, cz: -192, n: 4, heading: 2.95 },
  { team: 'red', label: '红·第3装甲连', cx: -338, cz: -112, n: 4, heading: 2.9 },
  { team: 'red', label: '红·滨海穿插群', cx: -250, cz: -68, n: 4, heading: -1.4 },
  { team: 'red', label: '红·预备队营', cx: -382, cz: -446, n: 4, heading: 0.8 }
];

export function createInitialTankSpecs() {
  const occupied = [];
  const specs = [];
  let blueNum = 0, redNum = 0;
  for (const sq of TANK_SQUADS) {
    for (let i = 0; i < sq.n; i++) {
      const col = i % 2, row = Math.floor(i / 2);
      const lx = (col - 0.5) * 28;
      const lz = (row - 0.5) * 34;
      // Rotate local offset by squad heading
      const ox = lx * Math.cos(sq.heading) + lz * Math.sin(sq.heading);
      const oz = -lx * Math.sin(sq.heading) + lz * Math.cos(sq.heading);
      const p = findNearestTankLand(sq.cx + ox, sq.cz + oz, occupied, 18, 150);
      occupied.push(p);
      if (sq.team === 'blue') {
        blueNum++;
        specs.push({
          code: `B-${String(blueNum).padStart(2, '0')}`,
          name: `${sq.label} ${col + 1}-${row + 1}`,
          team: 'blue',
          x: p.x, z: p.z,
          heading: sq.heading
        });
      } else {
        redNum++;
        specs.push({
          code: `R-${String(redNum).padStart(2, '0')}`,
          name: `${sq.label} ${col + 1}-${row + 1}`,
          team: 'red',
          x: p.x, z: p.z,
          heading: sq.heading
        });
      }
    }
  }
  return specs;
}

// Main north-south highway inland of beach + branch roads
export const ROAD_WAYPOINTS = [
  [
    [-462, 430], [-440, 330], [-405, 230], [-365, 135], [-342, 35], [-335, -65], [-338, -165], [-365, -255], [-410, -330], [-430, -465]
  ],
  [
    [-405, 230], [-355, 232], [-305, 225], [-258, 218]
  ],
  [
    [-338, -165], [-292, -162], [-250, -158]
  ],
  [
    [-365, -255], [-315, -228], [-282, -225]
  ]
];

export function sampleRoads(step = 6) {
  const lines = [];
  for (const wps of ROAD_WAYPOINTS) {
    const pts = [];
    for (let i = 0; i < wps.length - 1; i++) {
      const [x0, z0] = wps[i], [x1, z1] = wps[i + 1];
      const len = Math.hypot(x1 - x0, z1 - z0);
      const n = Math.max(2, Math.ceil(len / step));
      for (let k = 0; k < n; k++) {
        const t = k / n;
        const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
        if (terrainHeight(x, z) > 1.8) pts.push([x, terrainHeight(x, z), z]);
      }
    }
    const [lx, lz] = wps[wps.length - 1];
    if (terrainHeight(lx, lz) > 1.8) pts.push([lx, terrainHeight(lx, lz), lz]);
    lines.push(pts);
  }
  return lines;
}

export { PLATEAUS };
