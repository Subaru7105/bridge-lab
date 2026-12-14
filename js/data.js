// 材料・車両などの定数データ（学習用の仮定値。実際の製品仕様ではない）
// 単位系： 長さ m / 力 kN / 応力・ヤング率 kN/m² / 質量 kg / 金額 万円

export const G = 9.81; // 重力加速度 m/s²

/**
 * E: ヤング率 [kN/m²]
 * fa: 許容応力度 [kN/m²]
 * ft: 引っぱりの許容応力度 [kN/m²]（押す力と引っぱる力で強さがちがう材料だけに書く。なければ fa と同じ）
 * A: 断面積 [m²]
 * r: 断面二次半径 [m]（座屈計算に使用。I = A·r²）
 * density: 密度 [kg/m³]
 * costPerM: 1 mあたりの価格 [万円/m]
 * life: 基本の耐用年数 [年]（授業用の目安）
 * rainSens: 雨による耐用年数の縮みやすさ（0〜1。雨が多いと life × (1 − rainSens) まで縮む）
 */
export const MATERIALS = {
  wood: {
    key: 'wood', name: '天然木材', color: '#a8692f',
    E: 1.0e7, fa: 18000, A: 0.012, r: 0.0316, density: 500, costPerM: 0.5, life: 25, rainSens: 0.4,
    stars: { strength: 1, light: 4, cheap: 5 },
    desc: '安くて軽いが、強度が低い。長い部材を押すと曲がって（座屈して）折れやすい。',
  },
  glulam: {
    key: 'glulam', name: '集成材', color: '#d9902f',
    E: 1.2e7, fa: 24000, A: 0.015, r: 0.04, density: 550, costPerM: 0.9, life: 40, rainSens: 0.2,
    stars: { strength: 2, light: 4, cheap: 4 },
    desc: '薄い板を貼り合わせた木材。天然木材より太く丈夫で、品質のばらつきが少ない。',
  },
  steel: {
    key: 'steel', name: '鉄・鋼材', color: '#5b6b80',
    E: 2.0e8, fa: 160000, A: 0.0045, r: 0.06, density: 7850, costPerM: 2.0, life: 60, rainSens: 0.25,
    stars: { strength: 4, light: 1, cheap: 3 },
    desc: 'とても強く、たわみにくい。ただし重いので、橋自身の重さも大きな負担になる。',
  },
  cfrp: {
    key: 'cfrp', name: 'カーボン(CFRP)', color: '#1e293b',
    E: 1.0e8, fa: 400000, A: 0.003, r: 0.05, density: 1600, costPerM: 6.0, life: 80, rainSens: 0,
    stars: { strength: 4, light: 5, cheap: 1 },
    desc: '軽くて引っぱる力に非常に強い先端材料。細いので押されると座屈しやすく、価格もとても高い。',
  },
  // 鉄筋の入っていないコンクリート。引っぱりの強さは押す力の1/10とする
  concrete: {
    key: 'concrete', name: 'コンクリート', color: '#9a958a',
    E: 2.5e7, fa: 12000, ft: 1200, A: 0.04, r: 0.0577, density: 2400, costPerM: 1.6, life: 60, rainSens: 0.1,
    stars: { strength: 2, light: 1, cheap: 3 },
    desc: '押す力には強いが、引っぱる力にはとても弱く、すぐに割れる。とても重い。実際の橋では、中に鉄筋を入れて弱点を補う。',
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
    capTension: (m.ft ?? m.fa) * m.A,         // kN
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

export const SPANS = [12, 16, 20, 24, 28];

/**
 * 依頼（レベル1〜5）。条件は依頼書で決まり、生徒は変えられない。
 * vehicle: VEHICLES の id ／ rain [kN/m] ／ wind [kN] ／ budget [万円] ／ life: 希望の耐用年数 [年]
 * weights: 採点の配点（安全・コスト・耐用年数。合計100）。依頼主ごとに大事にすることが違う。
 * tier: 'challenge' はチャレンジ（Lv5 で★1以上をとると挑戦できる）
 * rules: 依頼ごとの縛り（守らないと受け取ってもらえない）
 *   materials: 使える材料 ／ maxMass: 総重量の上限 [kg] ／ maxMembers: 部材の本数の上限
 *   topSupportsOff: 崖の上の端の支点（L1・R1）が使えない（固定なしになる）
 */
export const MISSIONS = [
  {
    id: 'park', level: 1, client: '公園の管理人さん', icon: '🧑‍🌾',
    title: '公園の小川にかける橋',
    request: '公園の小川に、管理用の軽自動車が通れる小さな橋がほしいんです。予算はそこそこあります。',
    span: 12, vehicle: 'kei', rain: 0, wind: 0, windDir: 'right',
    budget: 30, life: 20, weights: { safety: 40, cost: 40, life: 20 },
  },
  {
    id: 'farm', level: 2, client: '農家の田中さん', icon: '👨‍🌾',
    title: '畑へ向かう農道の橋',
    request: '軽トラックに収穫した野菜を積んで畑と家を行き来したい。このあたりは雨が多いので、長もちする橋だとうれしいな。',
    span: 16, vehicle: 'light', rain: 1.0, wind: 0, windDir: 'right',
    budget: 70, life: 30, weights: { safety: 35, cost: 35, life: 30 },
  },
  {
    id: 'town', level: 3, client: '町役場の土木課', icon: '🏛️',
    title: '通学路の橋',
    request: '子どもたちの通学路で、路線バスも通ります。何よりも安全を第一に考えてください。35年は使える橋を希望します。',
    span: 20, vehicle: 'bus', rain: 0.5, wind: 0, windDir: 'right',
    budget: 130, life: 35, weights: { safety: 50, cost: 20, life: 30 },
  },
  {
    id: 'logistics', level: 4, client: '運送会社の社長', icon: '🚚',
    title: 'トラックが通る近道の橋',
    request: '大型トラックが通る近道を作りたい。谷には横風が吹きます。とにかくコストをおさえてほしい！',
    span: 20, vehicle: 'heavy', rain: 0, wind: 10, windDir: 'right',
    budget: 125, life: 20, weights: { safety: 30, cost: 50, life: 20 },
  },
  {
    id: 'quarry', level: 5, client: '工事会社の現場監督', icon: '👷',
    title: '石切り場のダンプ用の橋',
    request: '満載のダンプ（30 t）が毎日通る橋です。雨も風も強い場所ですが、35年は使いたい。予算はきびしいですよ。',
    span: 24, vehicle: 'dump', rain: 1.0, wind: 10, windDir: 'left',
    budget: 220, life: 35, weights: { safety: 35, cost: 30, life: 35 },
  },
  // ---------- チャレンジ ----------
  {
    id: 'resort', level: 6, tier: 'challenge', client: '観光協会の会長', icon: '🏞️',
    title: '観光地の木の橋',
    request: '景色に合う「木の橋」にしたいんです。観光客を乗せたミニバンが通ります。雨の多い山あいなので、長もちさせてくださいね。',
    span: 20, vehicle: 'van', rain: 1.0, wind: 0, windDir: 'right',
    budget: 80, life: 30, weights: { safety: 30, cost: 30, life: 40 },
    rules: { materials: ['wood', 'glulam'] },
  },
  {
    id: 'heli', level: 7, tier: 'challenge', client: '山小屋の主人', icon: '🚁',
    title: 'ヘリで運ぶ山奥の橋',
    request: '道がないので、橋の材料はヘリコプターで運びます。重すぎると運べません！ 小型トラックが通れる橋をお願いします。',
    span: 16, vehicle: 'light', rain: 0, wind: 0, windDir: 'right',
    budget: 200, life: 30, weights: { safety: 40, cost: 30, life: 30 },
    rules: { maxMass: 380 },
  },
  {
    id: 'rush', level: 8, tier: 'challenge', client: '道路会社の工事主任', icon: '🦺',
    title: '急ぎの工事の橋',
    request: '大雨で流された橋の代わりを、急いでかけたい。組み立てる部材の本数をできるだけ少なくしてください。中型トラックが通ります。',
    span: 20, vehicle: 'mid', rain: 0, wind: 0, windDir: 'right',
    budget: 85, life: 25, weights: { safety: 35, cost: 40, life: 25 },
    rules: { maxMembers: 13 },
  },
  {
    id: 'cliff', level: 9, tier: 'challenge', client: '地質調査の研究者', icon: '🪨',
    title: 'もろい崖にかける橋',
    request: '崖の上の端がもろくて、そこでは橋を支えられません。崖の中腹のかたい岩（下の赤い丸）で支えてください。路線バスが通ります。',
    span: 24, vehicle: 'bus', rain: 0, wind: 10, windDir: 'right',
    budget: 220, life: 30, weights: { safety: 40, cost: 30, life: 30 },
    rules: { topSupportsOff: true },
  },
  {
    id: 'final', level: 10, tier: 'challenge', client: '県の建設部長', icon: '🏆',
    title: '大きな谷の幹線道路の橋',
    request: '県の幹線道路になる大きな橋です。満載のダンプが毎日通り、雨も風も強い。予算は限られていますが、安全で長もちする橋を。これまでの工夫をすべて使ってください！',
    span: 28, vehicle: 'dump', rain: 1.0, wind: 15, windDir: 'left',
    budget: 330, life: 35, weights: { safety: 35, cost: 35, life: 30 },
  },
];
