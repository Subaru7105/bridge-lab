// 材料・車両などの定数データ（学習用の仮定値。実際の製品仕様ではない）
// 単位系： 長さ m / 力 kN / 応力・ヤング率 kN/m² / 質量 kg / 金額 万円

export const G = 9.81; // 重力加速度 m/s²

/**
 * E: ヤング率 [kN/m²]
 * fa: 許容応力度 [kN/m²]
 * A: 断面積 [m²]
 * r: 断面二次半径 [m]（座屈計算に使用。I = A·r²）
 * density: 密度 [kg/m³]
 * costPerM: 1 mあたりの価格 [万円/m]
 */
export const MATERIALS = {
  wood: {
    key: 'wood', name: '天然木材', color: '#a8692f',
    E: 1.0e7, fa: 18000, A: 0.012, r: 0.0316, density: 500, costPerM: 0.5,
    stars: { strength: 1, light: 4, cheap: 5 },
    desc: '安くて軽いが、強度が低い。長い部材を押すと曲がって（座屈して）折れやすい。',
  },
  glulam: {
    key: 'glulam', name: '集成材', color: '#d9902f',
    E: 1.2e7, fa: 24000, A: 0.015, r: 0.04, density: 550, costPerM: 0.9,
    stars: { strength: 2, light: 4, cheap: 4 },
    desc: '薄い板を貼り合わせた木材。天然木材より太く丈夫で、品質のばらつきが少ない。',
  },
  steel: {
    key: 'steel', name: '鉄・鋼材', color: '#5b6b80',
    E: 2.0e8, fa: 160000, A: 0.0045, r: 0.06, density: 7850, costPerM: 2.0,
    stars: { strength: 4, light: 1, cheap: 3 },
    desc: 'とても強く、たわみにくい。ただし重いので、橋自身の重さも大きな負担になる。',
  },
  cfrp: {
    key: 'cfrp', name: 'カーボン(CFRP)', color: '#1e293b',
    E: 1.0e8, fa: 400000, A: 0.003, r: 0.05, density: 1600, costPerM: 6.0,
    stars: { strength: 4, light: 5, cheap: 1 },
    desc: '軽くて引っぱる力に非常に強い先端材料。細いので押されると座屈しやすく、価格もとても高い。',
  },
};

export const MATERIAL_KEYS = Object.keys(MATERIALS);

/** 部材1本あたりの諸量 */
export function memberProps(matKey, L) {
  const m = MATERIALS[matKey];
  const mass = m.density * m.A * L;          // kg
  return {
    mass,
    weightKN: mass * G / 1000,                // kN
    cost: m.costPerM * L,                     // 万円
    capTension: m.fa * m.A,                   // kN
    capCrush: m.fa * m.A,                     // kN（圧縮・材料強度）
    capBuckle: Math.PI ** 2 * m.E * m.A * m.r * m.r / (L * L), // kN（オイラー座屈・両端ピン）
  };
}

/** 車両。wb = ホイールベース（前後の車軸間隔） */
export const VEHICLES = [
  { id: 'kei',    name: '軽自動車',         t: 1.0,  len: 3.4,  wb: 2.4, kind: 'car',   color: '#38bdf8' },
  { id: 'sedan',  name: '乗用車',           t: 1.5,  len: 4.5,  wb: 2.7, kind: 'car',   color: '#f87171' },
  { id: 'van',    name: 'ミニバン',         t: 2.0,  len: 4.8,  wb: 2.9, kind: 'van',   color: '#a78bfa' },
  { id: 'light',  name: '小型トラック',     t: 4.0,  len: 5.5,  wb: 3.0, kind: 'truck', color: '#34d399' },
  { id: 'mid',    name: '中型トラック',     t: 8.0,  len: 7.5,  wb: 4.0, kind: 'truck', color: '#fbbf24' },
  { id: 'bus',    name: '路線バス',         t: 14.0, len: 10.5, wb: 5.3, kind: 'bus',   color: '#60a5fa' },
  { id: 'heavy',  name: '大型トラック',     t: 20.0, len: 11.0, wb: 6.0, kind: 'truck', color: '#fb923c' },
  { id: 'dump',   name: '大型ダンプ（満載）', t: 30.0, len: 8.5,  wb: 4.5, kind: 'dump',  color: '#facc15' },
];

/** 地形（谷）の形状。span = 両岸の上端の間隔 */
export function terrain(span) {
  const slope = 0.16;       // 崖面の傾き（1 m下がるごとに外側へ0.16 m）
  const waterY = -7;
  const bottomY = -11;
  const leftFaceX = y => (y >= 0 ? 0 : y * slope);           // y<0 で負方向へ
  const rightFaceX = y => (y >= 0 ? span : span - y * slope);
  return {
    span, waterY, bottomY, slope, leftFaceX, rightFaceX,
    anchorLowY: -3,
    isInsideRock(x, y, tol = 0.05) {
      if (y > tol) return false;
      return x < leftFaceX(y) - tol || x > rightFaceX(y) + tol;
    },
  };
}

export const SPANS = [12, 16, 20, 24];
