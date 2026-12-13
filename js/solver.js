// 平面トラスの剛性マトリクス法（DOMに依存しない純粋な計算モジュール）
import { MATERIALS, memberProps } from './data.js';

/**
 * 連立一次方程式 K u = F を複数の右辺について解く（部分ピボット付きガウス消去）。
 * K: n×n の Float64Array（行優先）。破壊的に変更する。
 * 特異（構造が不安定）の場合は { singularCol } を返す。
 */
function solveDense(K, n, rhsList) {
  let maxDiag = 0;
  for (let i = 0; i < n; i++) maxDiag = Math.max(maxDiag, Math.abs(K[i * n + i]));
  if (n === 0) return { sols: rhsList.map(() => new Float64Array(0)) };
  if (maxDiag === 0) return { singularCol: 0 };
  const tol = maxDiag * 1e-10;
  const B = rhsList.map(r => Float64Array.from(r));
  const m = B.length;
  for (let k = 0; k < n; k++) {
    let piv = k, best = Math.abs(K[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(K[i * n + k]);
      if (v > best) { best = v; piv = i; }
    }
    if (best < tol) return { singularCol: k };
    if (piv !== k) {
      for (let j = k; j < n; j++) { const t = K[k * n + j]; K[k * n + j] = K[piv * n + j]; K[piv * n + j] = t; }
      for (let r = 0; r < m; r++) { const t = B[r][k]; B[r][k] = B[r][piv]; B[r][piv] = t; }
    }
    const pk = K[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = K[i * n + k] / pk;
      if (f === 0) continue;
      for (let j = k; j < n; j++) K[i * n + j] -= f * K[k * n + j];
      for (let r = 0; r < m; r++) B[r][i] -= f * B[r][k];
    }
  }
  for (let r = 0; r < m; r++) {
    const b = B[r];
    for (let i = n - 1; i >= 0; i--) {
      let s = b[i];
      for (let j = i + 1; j < n; j++) s -= K[i * n + j] * b[j];
      b[i] = s / K[i * n + i];
    }
  }
  return { sols: B };
}

/** 変位がこの値[m]を超えたら「ほぼ形を保てない構造」とみなす */
export const NEAR_MECHANISM_DISP = 1.0;

/**
 * 構造解析。
 * structure: { nodes:[{id,x,y,support:'pin'|'roller'|null}], members:[{id,a,b,mat}] }
 * loadCases: 配列。各要素は Map(nodeId -> [fx, fy])  [kN]
 * opts: { buckling: boolean }
 * 戻り値: 各荷重ケースの結果配列、または { ok:false, kind:'unstable', nodeId, reason }
 */
export function analyzeCases(structure, loadCases, opts = {}) {
  const { nodes, members } = structure;
  const buckling = opts.buckling !== false;

  // 部材につながっている節点と支点だけを計算対象にする（孤立した節点は無視）
  const used = new Set();
  for (const m of members) { used.add(m.a); used.add(m.b); }
  const active = nodes.filter(n => used.has(n.id));
  const index = new Map(active.map((n, i) => [n.id, i]));
  const isolated = nodes.filter(n => !used.has(n.id) && !n.support).map(n => n.id);

  if (members.length === 0) {
    return { ok: false, kind: 'unstable', nodeId: null, reason: 'empty', isolated };
  }

  const nd = active.length * 2;
  const K = new Float64Array(nd * nd);
  const mdata = [];
  for (const m of members) {
    const ia = index.get(m.a), ib = index.get(m.b);
    const A = active[ia], B = active[ib];
    const dx = B.x - A.x, dy = B.y - A.y, L = Math.hypot(dx, dy);
    if (L < 1e-6) continue;
    const mat = MATERIALS[m.mat];
    const k = mat.E * mat.A / L, c = dx / L, s = dy / L;
    const q = [c * c, c * s, s * s];
    const dofs = [2 * ia, 2 * ia + 1, 2 * ib, 2 * ib + 1];
    const kl = [
      [q[0], q[1], -q[0], -q[1]],
      [q[1], q[2], -q[1], -q[2]],
      [-q[0], -q[1], q[0], q[1]],
      [-q[1], -q[2], q[1], q[2]],
    ];
    for (let r = 0; r < 4; r++) for (let cc = 0; cc < 4; cc++) K[dofs[r] * nd + dofs[cc]] += k * kl[r][cc];
    const p = memberProps(m.mat, L);
    mdata.push({ m, ia, ib, L, c, s, k, p });
  }

  // 境界条件
  const fixed = new Uint8Array(nd);
  active.forEach((n, i) => {
    if (n.support === 'pin') { fixed[2 * i] = 1; fixed[2 * i + 1] = 1; }
    else if (n.support === 'roller') { fixed[2 * i + 1] = 1; }
  });
  const free = [];
  for (let d = 0; d < nd; d++) if (!fixed[d]) free.push(d);
  const nf = free.length;
  const Kr = new Float64Array(nf * nf);
  for (let i = 0; i < nf; i++) for (let j = 0; j < nf; j++) Kr[i * nf + j] = K[free[i] * nd + free[j]];

  const Fulls = loadCases.map(lc => {
    const F = new Float64Array(nd);
    for (const [id, f] of lc) {
      const i = index.get(id);
      if (i === undefined) continue;
      F[2 * i] += f[0]; F[2 * i + 1] += f[1];
    }
    return F;
  });
  const res = solveDense(Kr, nf, Fulls.map(F => free.map(d => F[d])));
  if (res.singularCol !== undefined) {
    const dof = free[res.singularCol];
    return { ok: false, kind: 'unstable', nodeId: dof !== undefined ? active[Math.floor(dof / 2)].id : null, reason: 'mechanism', isolated };
  }

  return res.sols.map((ur, ci) => {
    const u = new Float64Array(nd);
    free.forEach((d, i) => { u[d] = ur[i]; });
    const disp = new Map();
    let maxDisp = 0, maxDispId = null;
    active.forEach((n, i) => {
      const ux = u[2 * i], uy = u[2 * i + 1];
      disp.set(n.id, [ux, uy]);
      const d = Math.hypot(ux, uy);
      if (d > maxDisp) { maxDisp = d; maxDispId = n.id; }
    });
    if (maxDisp > NEAR_MECHANISM_DISP) {
      return { ok: false, kind: 'unstable', nodeId: maxDispId, reason: 'near-mechanism', isolated };
    }
    const mres = new Map();
    let maxRatio = 0, maxRatioId = null;
    for (const d of mdata) {
      const ext = (u[2 * d.ib] - u[2 * d.ia]) * d.c + (u[2 * d.ib + 1] - u[2 * d.ia + 1]) * d.s;
      const N = d.k * ext; // 引張が正
      let cap, mode;
      if (N >= 0) { cap = d.p.capTension; mode = 'tension'; }
      else if (buckling && d.p.capBuckle < d.p.capCrush) { cap = d.p.capBuckle; mode = 'buckle'; }
      else { cap = d.p.capCrush; mode = 'crush'; }
      const ratio = Math.abs(N) / cap;
      mres.set(d.m.id, { N, cap, ratio, mode, L: d.L });
      if (ratio > maxRatio) { maxRatio = ratio; maxRatioId = d.m.id; }
    }
    // 支点反力 R = K u - F（支点の自由度のみ）
    const F = Fulls[ci];
    const reactions = new Map();
    active.forEach((n, i) => {
      if (!n.support) return;
      const r = [0, 0];
      for (let a = 0; a < 2; a++) {
        const row = 2 * i + a;
        if (!fixed[row]) continue;
        let s = 0;
        for (let j = 0; j < nd; j++) s += K[row * nd + j] * u[j];
        r[a] = s - F[row];
      }
      reactions.set(n.id, r);
    });
    return { ok: true, disp, members: mres, maxRatio, maxRatioId, maxDisp, maxDispId, reactions, isolated };
  });
}

export function analyze(structure, loads, opts) {
  const r = analyzeCases(structure, [loads], opts);
  return Array.isArray(r) ? r[0] : r;
}
