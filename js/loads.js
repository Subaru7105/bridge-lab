// 荷重の組み立て（自重・車両・雨・風）
import { G, memberProps } from './data.js';
import { getNode } from './model.js';

function addF(F, id, fx, fy) {
  const f = F.get(id) || [0, 0];
  f[0] += fx; f[1] += fy;
  F.set(id, f);
}

/**
 * 道路面の上で、位置 x にある道路部材を探す（同じ x に複数あれば一番上）。
 * excluded: 破断して使えない部材ID
 */
export function roadAt(d, x, excluded = new Set()) {
  let best = null;
  for (const m of d.members) {
    if (!m.road || excluded.has(m.id)) continue;
    const a = getNode(d, m.a), b = getNode(d, m.b);
    const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x);
    if (x1 - x0 < 0.01 || x < x0 - 1e-6 || x > x1 + 1e-6) continue;
    const t = (x - a.x) / (b.x - a.x);
    const y = a.y + (b.y - a.y) * t;
    if (!best || y > best.y) best = { member: m, t, y };
  }
  return best;
}

/** 車軸の位置を返す（前輪・後輪） */
export function axlePositions(vehicle, carX) {
  return [carX + vehicle.wb / 2, carX - vehicle.wb / 2];
}

/**
 * 車両の荷重を道路部材に割り当てる。
 * 戻り値: { axles:[{x, P, onBridge, road}], gap:boolean }
 * 支間の外（崖の上）にある車軸は地面が受けるので橋には荷重を加えない。
 */
export function vehicleAxles(d, vehicle, carX, weightT, excluded) {
  const P = weightT * G / 2; // kN / 車軸
  const axles = [];
  let gap = false;
  for (const x of axlePositions(vehicle, carX)) {
    if (x <= 0.001 || x >= d.span - 0.001) { axles.push({ x, P, onBridge: false, road: null }); continue; }
    const road = roadAt(d, x, excluded);
    if (!road) gap = true;
    axles.push({ x, P, onBridge: true, road });
  }
  return { axles, gap };
}

/**
 * 荷重ベクトル（Map nodeId -> [fx, fy] kN）を作る。
 * parts: { self, rain, wind, axles }
 *  - self: 部材の自重（両端に半分ずつ）
 *  - rain: 道路部材に q [kN/m] × 水平長さ を両端へ半分ずつ
 *  - wind: 合計 W [kN] を、支点以外の節点に均等に横向きで加える（授業用の簡略化）
 *  - axles: 車軸荷重を道路部材の両端へ距離に応じて配分
 */
export function buildLoads(d, members, cond, axles = []) {
  const F = new Map();
  for (const m of members) {
    const a = getNode(d, m.a), b = getNode(d, m.b);
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    const w = memberProps(m.mat, L).weightKN;
    addF(F, m.a, 0, -w / 2); addF(F, m.b, 0, -w / 2);
    if (m.road && cond.rain > 0) {
      const r = cond.rain * Math.abs(b.x - a.x);
      addF(F, m.a, 0, -r / 2); addF(F, m.b, 0, -r / 2);
    }
  }
  if (cond.wind > 0) {
    const ids = new Set();
    for (const m of members) { ids.add(m.a); ids.add(m.b); }
    const free = [...ids].filter(id => !getNode(d, id).support);
    const dir = cond.windDir === 'left' ? -1 : 1;
    for (const id of free) addF(F, id, dir * cond.wind / free.length, 0);
  }
  for (const ax of axles) {
    if (!ax.onBridge || !ax.road) continue;
    const { member, t } = ax.road;
    addF(F, member.a, 0, -ax.P * (1 - t));
    addF(F, member.b, 0, -ax.P * t);
  }
  return F;
}

/** 部分的な荷重（車両1t分だけ）。限界重量の推定に使う */
export function unitVehicleLoads(d, vehicle, carX, excluded) {
  const { axles, gap } = vehicleAxles(d, vehicle, carX, 1, excluded);
  return { F: buildLoads(d, [], { rain: 0, wind: 0 }, axles), gap, axles };
}
