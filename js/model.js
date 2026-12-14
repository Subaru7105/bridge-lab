// 橋の設計データ（節点・部材）と編集操作、プリセット
import { MATERIALS, memberProps, terrain } from './data.js';

export const MAX_MEMBER_LENGTH = 10; // m
export const MIN_MEMBER_LENGTH = 0.4; // m

/** 両岸の支点（アンカー）。上端と崖の中腹に1つずつ */
function anchorNodes(span) {
  const t = terrain(span);
  const yl = t.anchorLowY;
  return [
    { id: 'L1', x: 0, y: 0, anchor: true, support: 'pin' },
    { id: 'L2', x: +(t.leftFaceX(yl)).toFixed(3), y: yl, anchor: true, support: 'pin' },
    { id: 'R1', x: span, y: 0, anchor: true, support: 'pin' },
    { id: 'R2', x: +(t.rightFaceX(yl)).toFixed(3), y: yl, anchor: true, support: 'pin' },
  ];
}

export function emptyDesign(span = 20) {
  return { span, nodes: anchorNodes(span), members: [], seq: 1, name: 'オリジナル' };
}

export function cloneDesign(d) {
  return JSON.parse(JSON.stringify(d));
}

export function getNode(d, id) { return d.nodes.find(n => n.id === id); }

export function addNode(d, x, y) {
  const id = 'n' + d.seq++;
  d.nodes.push({ id, x: round3(x), y: round3(y), anchor: false, support: null });
  return id;
}

export function memberLength(d, m) {
  const a = getNode(d, m.a), b = getNode(d, m.b);
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function canAddMember(d, a, b) {
  if (a === b) return { ok: false, msg: '同じ節点どうしはつなげません。' };
  if (d.members.some(m => (m.a === a && m.b === b) || (m.a === b && m.b === a))) {
    return { ok: false, msg: 'その2つの節点はすでにつながっています。' };
  }
  const A = getNode(d, a), B = getNode(d, b);
  const L = Math.hypot(B.x - A.x, B.y - A.y);
  if (L < MIN_MEMBER_LENGTH) return { ok: false, msg: '部材が短すぎます。' };
  if (L > MAX_MEMBER_LENGTH) return { ok: false, msg: `部材は ${MAX_MEMBER_LENGTH} m までです（今は ${L.toFixed(1)} m）。途中に節点を置きましょう。` };
  if (A.anchor && B.anchor) return { ok: false, msg: '支点どうしをつなぐ必要はありません（地面で固定されています）。' };
  return { ok: true };
}

export function addMember(d, a, b, mat, road) {
  const chk = canAddMember(d, a, b);
  if (!chk.ok) return chk;
  const id = 'm' + d.seq++;
  d.members.push({ id, a, b, mat, road: !!road });
  return { ok: true, id };
}

export function removeMember(d, id) {
  d.members = d.members.filter(m => m.id !== id);
}

export function removeNode(d, id) {
  const n = getNode(d, id);
  if (!n || n.anchor) return false;
  d.members = d.members.filter(m => m.a !== id && m.b !== id);
  d.nodes = d.nodes.filter(x => x.id !== id);
  return true;
}

export function isValidPosition(d, x, y) {
  const t = terrain(d.span);
  if (x < -5 || x > d.span + 5 || y > 9 || y < t.waterY + 0.3) return false;
  return !t.isInsideRock(x, y);
}

/** 全体の重量・コストなど */
export function designStats(d) {
  let mass = 0, cost = 0, length = 0;
  const byMat = {};
  for (const m of d.members) {
    const L = memberLength(d, m);
    const p = memberProps(m.mat, L);
    mass += p.mass; cost += p.cost; length += L;
    byMat[m.mat] = (byMat[m.mat] || 0) + L;
  }
  return { mass, cost, length, count: d.members.length, byMat };
}

/** 道路面が両岸の間を途切れずに覆っているか（x方向の区間で判定） */
export function roadCoverage(d, excluded = new Set()) {
  const segs = d.members.filter(m => m.road && !excluded.has(m.id)).map(m => {
    const a = getNode(d, m.a), b = getNode(d, m.b);
    return [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  }).filter(s => s[1] - s[0] > 0.01).sort((p, q) => p[0] - q[0]);
  const gaps = [];
  let reach = 0;
  for (const [s, e] of segs) {
    if (s > reach + 0.01) gaps.push([reach, Math.min(s, d.span)]);
    reach = Math.max(reach, e);
    if (reach >= d.span) break;
  }
  if (reach < d.span - 0.01) gaps.push([reach, d.span]);
  return gaps.filter(g => g[1] > g[0] + 0.01 && g[0] < d.span);
}

/**
 * 車が通れる道路が、端から端までできているか。
 * アーチや斜めの部材を道路面として描いただけのときは、急すぎるので数えない
 */
export function roadComplete(d) {
  const steep = new Set(d.members.filter(m => {
    const a = getNode(d, m.a), b = getNode(d, m.b);
    return Math.abs(b.y - a.y) > 0.5 * Math.abs(b.x - a.x);
  }).map(m => m.id));
  return roadCoverage(d, steep).length === 0;
}

function round3(v) { return Math.round(v * 1000) / 1000; }

// ---------------- プリセット ----------------
function panelInfo(span) {
  const n = Math.max(3, Math.round(span / 4));
  const p = span / n;
  const h = Math.min(4.5, Math.max(3, Math.round(span / 5 * 2) / 2));
  return { n, p, h };
}

function buildDeck(d, mat, n = panelInfo(d.span).n) {
  const p = d.span / n;
  const b = ['L1'];
  for (let i = 1; i < n; i++) b.push(addNode(d, i * p, 0));
  b.push('R1');
  for (let i = 0; i < n; i++) addMember(d, b[i], b[i + 1], mat, true);
  return b;
}

const PRESET_BUILDERS = {
  warren(d, mat) {
    const { n, p, h } = panelInfo(d.span);
    const b = buildDeck(d, mat);
    const t = [];
    for (let i = 0; i < n; i++) t.push(addNode(d, (i + 0.5) * p, h));
    for (let i = 0; i < n - 1; i++) addMember(d, t[i], t[i + 1], mat);
    for (let i = 0; i < n; i++) { addMember(d, b[i], t[i], mat); addMember(d, t[i], b[i + 1], mat); }
  },
  pratt(d, mat) { trussWithVerticals(d, mat, 'pratt'); },
  howe(d, mat) { trussWithVerticals(d, mat, 'howe'); },
  curved(d, mat) {
    // プラットとくらべられるよう、区切りの数はそろえ、中央だけ 1 m 高くする（3区間では弓形にならないので4区間にする）
    const { n, h } = panelInfo(d.span);
    trussWithVerticals(d, mat, 'pratt', Math.max(4, n), u => (h + 1) * (1 - 0.6 * u * u));
  },
  arch(d, mat) {
    const { n, p } = panelInfo(d.span);
    const b = buildDeck(d, mat);
    const L2 = getNode(d, 'L2'), R2 = getNode(d, 'R2');
    const crown = -0.9;
    const xm = d.span / 2, half = (R2.x - L2.x) / 2;
    const archY = x => crown + (L2.y - crown) * ((x - xm) / half) ** 2;
    const a = ['L2'];
    for (let i = 1; i < n; i++) a.push(addNode(d, i * p, archY(i * p)));
    a.push('R2');
    for (let i = 0; i < n; i++) addMember(d, a[i], a[i + 1], mat);
    for (let i = 1; i < n; i++) addMember(d, b[i], a[i], mat);
    for (let j = 0; j < n; j++) {
      if (j === 0) { addMember(d, 'L1', a[1], mat); continue; }
      if (j === n - 1) { addMember(d, a[n - 1], 'R1', mat); continue; }
      if (j + 0.5 < n / 2) addMember(d, b[j], a[j + 1], mat); else addMember(d, a[j], b[j + 1], mat);
    }
  },
  frame(d, mat) {
    // 四角形だけ（斜材なし）→ 不安定になる例
    const { n, p, h } = panelInfo(d.span);
    const b = buildDeck(d, mat);
    const t = [];
    for (let i = 0; i <= n; i++) t.push(addNode(d, i * p, h));
    for (let i = 0; i < n; i++) addMember(d, t[i], t[i + 1], mat);
    for (let i = 0; i <= n; i++) addMember(d, b[i], t[i], mat);
  },
  deck(d, mat) {
    buildDeck(d, mat);
  },
};

/** 縦の部材があるトラス。heightAt(u) は上の節点の高さ（u = 中央で 0、両端で ±1） */
function trussWithVerticals(d, mat, type, n = panelInfo(d.span).n, heightAt = () => panelInfo(d.span).h) {
  const p = d.span / n;
  const b = buildDeck(d, mat, n);
  const t = [null];
  for (let i = 1; i < n; i++) t.push(addNode(d, i * p, heightAt(2 * i / n - 1)));
  for (let i = 1; i < n - 1; i++) addMember(d, t[i], t[i + 1], mat);
  for (let i = 1; i < n; i++) addMember(d, b[i], t[i], mat);
  addMember(d, b[0], t[1], mat);
  addMember(d, t[n - 1], b[n], mat);
  for (let j = 1; j < n - 1; j++) {
    const leftHalf = j + 0.5 < n / 2;
    const downToCenter = (type === 'pratt') === leftHalf;
    if (downToCenter) addMember(d, t[j], b[j + 1], mat); else addMember(d, b[j], t[j + 1], mat);
  }
}

// freeOnly: フリー設計だけで選べる（依頼では自分で描いて試してほしい形）
// retired: もう選べない。前に作った橋を「サンプルのまま」と見分けるためだけに残す
export const PRESETS = [
  { id: 'warren', name: 'ワーレントラス（標準）', note: '正三角形に近い三角形を並べた形。' },
  { id: 'pratt', name: 'プラットトラス', note: '縦の部材と、中央へ下がる斜めの部材。' },
  { id: 'howe', name: 'ハウトラス', note: 'プラットと斜めの向きが逆。', retired: true },
  { id: 'curved', name: '曲弦トラス（上が弓形）', note: '大きな力がかかる中央を高くした形。プラットトラスとくらべてみよう。', freeOnly: true },
  { id: 'arch', name: 'アーチ橋（上路式）', note: '下のアーチで支え、崖の中腹の支点を使う。' },
  { id: 'frame', name: '四角形だけ（斜めの部材なし）', note: '三角形がないとどうなるか試す例。' },
  { id: 'deck', name: '道路だけ', note: '道路面の部材だけを並べた例。' },
  { id: 'empty', name: '何もない状態から作る', note: '' },
];

/** 選べるサンプル（依頼のときは、フリー設計だけのものをのぞく） */
export function presetChoices(inMission) { return PRESETS.filter(p => !p.retired && !(inMission && p.freeOnly)); }

export function presetDesign(id, span = 20, mat = 'wood') {
  const d = emptyDesign(span);
  if (PRESET_BUILDERS[id]) PRESET_BUILDERS[id](d, mat);
  const p = PRESETS.find(x => x.id === id);
  d.name = p && id !== 'empty' ? p.name : 'オリジナル';
  return d;
}

export function materialName(key) { return MATERIALS[key]?.name ?? key; }
