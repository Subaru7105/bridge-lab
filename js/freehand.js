// 手描きの線を、節点と部材に区切る。UI や描画には依存しない。
// - 角には節点を置く
// - まっすぐな所は区切らない（支える部材のない余分な節点ができて、不安定になるため）
// - 曲線は約2 mごとに等間隔で区切る
// - 角や端がほかの部材に触れたら、その部材を分けてつなぐ
import { MAX_MEMBER_LENGTH, MIN_MEMBER_LENGTH, getNode, addNode, addMember, canAddMember, removeNode, isValidPosition } from './model.js';

export const CURVE_SEG = 2.0;   // 曲線を区切る長さ [m]
const STEP = 0.1;               // 軌跡を調べる間隔 [m]
const WINDOW = 1.0;             // 角を調べるときに、前後に見る長さ [m]
const CORNER = 35 * Math.PI / 180; // これより大きく曲がっていれば角とみなす

/** 両端を結んだ線からこれより離れていれば、手ぶれではなく「曲がっている」とみなす [m] */
const bendLimit = (chord, fuzz) => Math.max(0.5, 1.3 * fuzz, 0.06 * chord);

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const round3 = v => Math.round(v * 1000) / 1000;
/** 点 p から線分 ab への距離と、いちばん近い点の位置（t: 0〜1） */
function toSegment(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
  const t = L2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2)) : 0;
  const q = [a[0] + dx * t, a[1] + dy * t];
  return { d: dist(p, q), t, q };
}

/** 軌跡を細かい等間隔の点列にする（マウスの通知の粗さに左右されないように） */
function resample(path, step) {
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + dist(path[i], path[i - 1]));
  const total = cum[cum.length - 1], n = Math.max(1, Math.round(total / step)), out = [];
  for (let k = 0, i = 1; k <= n; k++) {
    const len = total * k / n;
    while (i < path.length - 1 && cum[i] < len) i++;
    const t = Math.min(1, Math.max(0, (len - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)));
    out.push([path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t]);
  }
  return out;
}

/** 前後0.4 mでならして、細かい手ぶれを消した点列（向きや長さを測るときに使う） */
function smoothed(pts) {
  const last = pts.length - 1;
  return pts.map((_, i) => {
    const r = Math.min(4, i, last - i), part = pts.slice(i - r, i + r + 1);
    return [0, 1].map(c => part.reduce((sum, q) => sum + q[c], 0) / part.length);
  });
}

/** 角の位置（点列の番号）。手ぶれ（bendLimit より小さいずれ）は角とみなさない */
function findCorners(pts, fuzz) {
  const w = Math.round(WINDOW / STEP), last = pts.length - 1;
  const smooth = smoothed(pts);
  const turn = smooth.map((p, i) => {
    const a = smooth[Math.max(0, i - w)], b = smooth[Math.min(last, i + w)];
    if (i < w / 2 || last - i < w / 2) return 0;
    const t = Math.atan2(b[1] - p[1], b[0] - p[0]) - Math.atan2(p[1] - a[1], p[0] - a[0]);
    return Math.abs(Math.atan2(Math.sin(t), Math.cos(t)));
  });
  const found = [];
  turn.forEach((v, i) => {
    if (v < CORNER) return;
    for (let j = Math.max(0, i - w); j <= Math.min(last, i + w); j++) if (turn[j] > v || (turn[j] === v && j < i)) return;
    found.push(i);
  });
  // 前後の角を結んだ線からほとんど離れていないものは、手ぶれとして外す
  for (;;) {
    const all = [0, ...found, last];
    let worst = -1, min = 1;
    found.forEach((c, k) => {
      const a = pts[all[k]], b = pts[all[k + 2]], rate = toSegment(pts[c], a, b).d / bendLimit(dist(a, b), fuzz);
      if (rate < min) { min = rate; worst = k; }
    });
    if (worst < 0) return found;
    found.splice(worst, 1);
  }
}

/** 点に近い部材。端の近くは除く（端は節点として扱う） */
function nearMember(d, p, tol) {
  let best = null;
  for (const m of d.members) {
    const A = getNode(d, m.a), B = getNode(d, m.b), a = [A.x, A.y], b = [B.x, B.y];
    const s = toSegment(p, a, b);
    if (s.d > tol || dist(s.q, a) < MIN_MEMBER_LENGTH || dist(s.q, b) < MIN_MEMBER_LENGTH) continue;
    if (!best || s.d < best.d) best = { id: m.id, a, b, ...s };
  }
  return best;
}

/**
 * 手描きの軌跡から、節点の並びを決める（設計は変えない）。
 * opts: { startId, endId: 吸着した節点, snap: 方眼に合わせるか, fuzz: 手ぶれとみなす幅 [m] }
 * 戻り値: [{ x, y, id（今ある節点）, auto（長さの都合だけで置いた点） }]
 */
export function planFreehand(d, path, { startId = null, endId = null, snap = true, fuzz = 0.5 } = {}) {
  const line = path.map(p => [p[0], p[1]]);
  const start = startId && getNode(d, startId), end = endId && getNode(d, endId);
  if (start) line[0] = [start.x, start.y];
  if (end) { if (line.length > 1) line[line.length - 1] = [end.x, end.y]; else line.push([end.x, end.y]); }
  const pts = resample(line, STEP);
  const marks = [0, ...findCorners(pts, fuzz), pts.length - 1];
  const tol = Math.max(0.8, 1.5 * fuzz); // 節点・部材・道路の高さに吸着する距離 [m]

  // 角と両端の位置：今ある節点 → 今ある部材 → この線の前の角 → 方眼 の順に合わせる
  const vertices = [];
  marks.forEach((i, k) => {
    const p = pts[i];
    let node = k === 0 ? start : k === marks.length - 1 ? end : null, best = Infinity;
    if (!node) for (const n of d.nodes) {
      const r = dist(p, [n.x, n.y]) / (n.anchor ? Math.max(0.9, tol) : tol);
      if (r < 1 && r < best) { best = r; node = n; }
    }
    if (node) { vertices.push({ x: node.x, y: node.y, id: node.id, i }); return; }
    const g = snap ? p.map(v => Math.round(v * 2) / 2) : p;
    if (snap && Math.abs(p[1]) < tol) g[1] = 0; // 道路の高さに合わせる（三角形を先に描いても、道路とつながるように）
    const m = nearMember(d, p, tol);
    if (m) {
      const s = toSegment(g, m.a, m.b); // 方眼の点が部材の上にあれば、そこを使う
      const q = s.d < 0.02 && dist(g, m.a) >= MIN_MEMBER_LENGTH && dist(g, m.b) >= MIN_MEMBER_LENGTH ? g : m.q;
      vertices.push({ x: round3(q[0]), y: round3(q[1]), id: null, i });
      return;
    }
    const own = vertices.find(v => dist(p, [v.x, v.y]) < tol);
    if (own) { vertices.push({ ...own, i }); return; }
    const q = isValidPosition(d, ...g) ? g : p;
    if (isValidPosition(d, ...q)) vertices.push({ x: round3(q[0]), y: round3(q[1]), id: null, i });
  });

  const out = [];
  const push = v => {
    const prev = out[out.length - 1];
    if (prev && ((prev.id && prev.id === v.id) || Math.hypot(prev.x - v.x, prev.y - v.y) < 0.3)) return;
    out.push({ x: v.x, y: v.y, id: v.id || null, auto: !!v.auto });
  };
  vertices.forEach((v, k) => {
    if (k) section(vertices[k - 1], v).forEach(push);
    push(v);
  });
  return out;

  /** 角と角のあいだに置く点 */
  function section(A, B) {
    const raw = pts.slice(A.i, B.i + 1), a = [A.x, A.y], b = [B.x, B.y];
    const dev = Math.max(...raw.map(p => toSegment(p, raw[0], raw[raw.length - 1]).d));
    const straight = dev <= bendLimit(dist(raw[0], raw[raw.length - 1]), fuzz);
    // 途中で今ある節点の上を通るなら、そこでもつなぐ
    const base = straight ? [a, b] : [a, ...smoothed(raw).slice(1, -1), b];
    const cum = [0];
    for (let i = 1; i < base.length; i++) cum.push(cum[i - 1] + dist(base[i], base[i - 1]));
    const total = cum[cum.length - 1];
    const stops = [];
    for (const n of d.nodes) {
      if (n.id === A.id || n.id === B.id) continue;
      let best = { d: straight ? tol : 0.5 };
      for (let i = 1; i < base.length; i++) {
        const s = toSegment([n.x, n.y], base[i - 1], base[i]);
        if (s.d < best.d) best = { d: s.d, at: cum[i - 1] + (cum[i] - cum[i - 1]) * s.t };
      }
      if (best.at > 0.5 && best.at < total - 0.5) stops.push({ x: n.x, y: n.y, id: n.id, at: best.at });
    }
    stops.sort((p, q) => p.at - q.at);
    const res = [];
    let from = { x: a[0], y: a[1], at: 0 };
    for (const to of [...stops, { x: b[0], y: b[1], at: total }]) {
      const len = to.at - from.at;
      const n = straight ? Math.ceil(len / MAX_MEMBER_LENGTH - 1e-6) : Math.max(1, Math.round(len / CURVE_SEG));
      for (let j = 1; j < n; j++) {
        const t = j / n;
        let p;
        if (straight) p = [round3(from.x + (to.x - from.x) * t), round3(from.y + (to.y - from.y) * t)];
        else {
          const at = from.at + len * t;
          let i = 1; while (i < base.length - 1 && cum[i] < at) i++;
          const u = (at - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
          p = [0, 1].map(c => base[i - 1][c] + (base[i][c] - base[i - 1][c]) * u);
          if (snap) p = p.map(v => Math.round(v * 10) / 10); // 粗い方眼に寄せると等間隔がくずれる
        }
        if (isValidPosition(d, p[0], p[1])) res.push({ x: p[0], y: p[1], id: null, auto: straight });
      }
      if (to.id) res.push(to);
      from = to;
    }
    return res;
  }
}

/** 位置 (x, y) の節点を用意する。部材の上なら、その部材を2本に分けてつなぐ */
export function attachPoint(d, x, y) {
  const near = d.nodes.find(n => Math.hypot(n.x - x, n.y - y) < 0.2);
  if (near) return near.id;
  const m = nearMember(d, [x, y], 0.02);
  const id = addNode(d, x, y);
  if (m) {
    const old = d.members.find(k => k.id === m.id);
    d.members = d.members.filter(k => k !== old);
    addMember(d, old.a, id, old.mat, old.road);
    addMember(d, id, old.b, old.mat, old.road);
  }
  return id;
}

/** 手描きの点列から部材を作る。戻り値は作った部材の本数 */
export function applyFreehand(d, pts, mat, road) {
  const ids = pts.map(p => {
    if (p.id) return p.id;
    const count = d.nodes.length, id = attachPoint(d, p.x, p.y);
    if (p.auto && d.nodes.length > count) getNode(d, id).auto = true;
    return id;
  });
  let made = 0;
  for (let i = 1; i < ids.length; i++) if (canAddMember(d, ids[i - 1], ids[i]).ok) { addMember(d, ids[i - 1], ids[i], mat, road); made++; }
  mergeAutoNodes(d);
  return made;
}

/** 長さの都合だけで置いた点のうち、ほかの部材がつながらず、つなぎ直しても長さの上限内のものを消す */
function mergeAutoNodes(d) {
  for (const n of d.nodes.filter(x => x.auto)) {
    const ms = d.members.filter(m => m.a === n.id || m.b === n.id);
    if (ms.length !== 2 || ms[0].mat !== ms[1].mat || ms[0].road !== ms[1].road) continue;
    const [a, b] = ms.map(m => (m.a === n.id ? m.b : m.a));
    const A = getNode(d, a), B = getNode(d, b);
    if (toSegment([n.x, n.y], [A.x, A.y], [B.x, B.y]).d > 0.02 || !canAddMember(d, a, b).ok) continue;
    const { mat, road } = ms[0];
    removeNode(d, n.id);
    addMember(d, a, b, mat, road);
  }
}
