// シミュレーションの進行管理（車両走行・部材の破断・崩壊アニメーション）
// UI や描画には依存しない。
import { analyze, analyzeCases } from './solver.js';
import { buildLoads, vehicleAxles, unitVehicleLoads, roadAt } from './loads.js';
import { getNode } from './model.js';
import { memberProps, terrain, G } from './data.js';

export const BREAK_LABEL = {
  tension: '引っぱられて破断',
  crush: '押しつぶされて破壊',
  buckle: '押されて座屈（くの字に折れる）',
};

/** 解析用の構造データ（破断した部材を除く） */
export function structureOf(d, excluded = new Set()) {
  return {
    nodes: d.nodes.map(n => ({ id: n.id, x: n.x, y: n.y, support: n.support })),
    members: d.members.filter(m => !excluded.has(m.id)),
  };
}

/** 車なし（自重・雨・風）での静的チェック */
export function staticCheck(d, cond, opts) {
  const st = structureOf(d);
  return analyze(st, buildLoads(d, st.members, cond, []), opts);
}

/**
 * 不安定な理由を、直し方が分かる形で1つ選ぶ。
 * kind: apart（支点につながっていない）／ loose（部材が1本だけの点）／ straight（まっすぐ並ぶだけで支えのない点）／ shape（そのほか）
 * 戻り値: { kind, nodeId（示す点）, count（同じ理由の点の数） }
 */
export function explainUnstable(d, nodeId = null) {
  const next = new Map(d.nodes.map(n => [n.id, []]));
  for (const m of d.members) { next.get(m.a).push(m.b); next.get(m.b).push(m.a); }
  const reached = new Set(d.nodes.filter(n => n.support).map(n => n.id));
  for (const id of reached) for (const k of next.get(id)) reached.add(k);
  const free = d.nodes.filter(n => !n.support && next.get(n.id).length);
  const groups = {
    apart: free.filter(n => !reached.has(n.id)),
    loose: free.filter(n => next.get(n.id).length === 1),
    straight: free.filter(n => {
      const dirs = next.get(n.id).map(id => { const o = getNode(d, id), L = Math.hypot(o.x - n.x, o.y - n.y); return [(o.x - n.x) / L, (o.y - n.y) / L]; });
      return dirs.length > 1 && dirs.every(v => Math.abs(v[0] * dirs[0][1] - v[1] * dirs[0][0]) < 0.02);
    }),
  };
  for (const [kind, list] of Object.entries(groups)) {
    if (list.length) return { kind, nodeId: (list.find(n => n.id === nodeId) || list[0]).id, count: list.length };
  }
  return { kind: 'shape', nodeId, count: 0 };
}

/**
 * 車をいろいろな位置に置いた荷重ケースをまとめて解く（重ね合わせ用）。
 * 戻り値: { ok, st, xs, r0（自重・雨・風だけの結果）, units（1tあたりの車両荷重の結果の配列） }
 */
function vehicleCases(d, cond, vehicle, opts) {
  const st = structureOf(d);
  const dead = buildLoads(d, st.members, cond, []);
  const xs = [];
  for (let x = -vehicle.wb / 2 + 0.05; x <= d.span + vehicle.wb / 2 - 0.05; x += 0.25) xs.push(x);
  const loads = [];
  for (const x of xs) {
    const u = unitVehicleLoads(d, vehicle, x);
    if (u.gap) return { ok: false, reason: 'gap' };
    loads.push(u.F);
  }
  const res = analyzeCases(st, [dead, ...loads], opts);
  if (!Array.isArray(res) || res.some(r => !r.ok)) return { ok: false, reason: 'unstable' };
  return { ok: true, st, xs, r0: res[0], units: res.slice(1) };
}

/** 部材の許容値（引張・圧縮）。座屈を考えるときは圧縮側に座屈荷重も入れる */
function capsOf(m, L, opts) {
  const p = memberProps(m.mat, L);
  return { capT: p.capTension, capC: opts.buckling !== false ? Math.min(p.capCrush, p.capBuckle) : p.capCrush };
}

/**
 * 限界重量の推定：車をいろいろな位置に置き、最初にどれかの部材が許容値に達する車両重量を求める。
 * （構造は線形なので、自重などの荷重と1tあたりの車両荷重を重ね合わせて計算できる）
 */
export function estimateLimit(d, cond, vehicle, opts) {
  const c = vehicleCases(d, cond, vehicle, opts);
  if (!c.ok) return { ok: false, reason: c.reason };
  let best = { t: Infinity, memberId: null, x: null, mode: null };
  for (const m of c.st.members) {
    const { L, N: N0 } = c.r0.members.get(m.id);
    const { capT, capC } = capsOf(m, L, opts);
    if (N0 > capT || N0 < -capC) { best = { t: 0, memberId: m.id, x: null, mode: N0 > 0 ? 'tension' : 'compress' }; continue; }
    for (let i = 0; i < c.units.length; i++) {
      const Nu = c.units[i].members.get(m.id).N;
      let W = Infinity, mode = null;
      if (Nu > 1e-12) { W = (capT - N0) / Nu; mode = 'tension'; }
      else if (Nu < -1e-12) { W = (capC + N0) / -Nu; mode = 'compress'; }
      if (W < best.t) best = { t: W, memberId: m.id, x: c.xs[i], mode };
    }
  }
  return { ok: true, limitT: best.t, memberId: best.memberId, carX: best.x, mode: best.mode };
}

/**
 * 重さ weightT の車が渡るあいだに、各部材が受ける一番大きな負荷率（力 ÷ 許容値）。
 * 戻り値: { ok, ratios: Map(部材ID → 負荷率) }
 */
export function demandRatios(d, cond, vehicle, weightT, opts) {
  const c = vehicleCases(d, cond, vehicle, opts);
  if (!c.ok) return { ok: false, reason: c.reason };
  const ratios = new Map();
  for (const m of c.st.members) {
    const { L, N: N0 } = c.r0.members.get(m.id);
    const { capT, capC } = capsOf(m, L, opts);
    const ratioOf = N => (N >= 0 ? N / capT : -N / capC);
    let r = ratioOf(N0);
    for (const u of c.units) r = Math.max(r, ratioOf(N0 + weightT * u.members.get(m.id).N));
    ratios.set(m.id, r);
  }
  return { ok: true, ratios };
}

export class Simulation {
  constructor() { this.reset(); }

  reset() {
    this.phase = 'idle';
    this.design = null;
    this.carX = null;
    this.broken = new Map();
    this.envelope = new Map();
    this.peakN = new Map(); // 部材ID → 負荷率が最大だったときの力（引っぱりが正）
    this.current = null;
    this.maxRatio = 0;
    this.maxRatioId = null;
    this.maxDisp = 0;
    this.outcome = null;
    this.events = [];
    this.unstableNode = null;
    this.particles = null;
    this.carBody = null;
    this.time = 0;
    this.collapseTime = 0;
    this.gapHit = false;
  }

  get active() { return this.phase === 'running' || this.phase === 'paused' || this.phase === 'collapsing'; }
  get hasResult() { return this.phase !== 'idle'; }

  /** 試験開始 */
  start(design, cond, vehicle, weightT, opts, displayScale) {
    this.reset();
    this.design = design;
    this.cond = cond;
    this.vehicle = vehicle;
    this.weightT = weightT;
    this.opts = opts;
    this.displayScale = displayScale;
    this.startX = -vehicle.len / 2 - 1.2;
    this.endX = design.span + vehicle.len / 2 + 1.2;
    this.carX = this.startX;
    this.phase = 'running';
    // 車が橋に乗る前（自重・雨・風だけ）で不安定・破損がないか確認
    this.evaluate();
  }

  pause() { if (this.phase === 'running') this.phase = 'paused'; }
  resume() { if (this.phase === 'paused') this.phase = 'running'; }

  step(dt) {
    if (this.phase === 'running') {
      this.time += dt;
      this.carX += this.cond.speed * dt;
      if (this.carX >= this.endX) {
        this.carX = this.endX;
        this.evaluate();
        if (this.phase === 'running') this.finish(this.broken.size ? 'damaged' : 'success');
        return;
      }
      this.evaluate();
    } else if (this.phase === 'collapsing') {
      this.physicsStep(dt);
    }
  }

  /** 試験中の最大の負荷率と、そのときの力を覚える */
  recordPeak(id, mr) {
    if (mr.ratio < (this.envelope.get(id) ?? -1)) return;
    this.envelope.set(id, mr.ratio);
    this.peakN.set(id, mr.N);
  }

  excluded() { return new Set(this.broken.keys()); }

  evaluate() {
    const d = this.design;
    for (let guard = 0; guard <= d.members.length; guard++) {
      const ex = this.excluded();
      const st = structureOf(d, ex);
      const { axles, gap } = vehicleAxles(d, this.vehicle, this.carX, this.weightT, ex);
      const loads = buildLoads(d, st.members, this.cond, gap ? [] : axles);
      const res = st.members.length ? analyze(st, loads, this.opts) : { ok: false, kind: 'unstable', nodeId: null };
      if (!res.ok) {
        this.unstableNode = res.nodeId;
        this.startCollapse(this.broken.size ? 'collapsed' : 'unstable');
        return;
      }
      // 許容値を超えた部材のうち、最も負荷率が大きいものを1本ずつ破断させて再計算する
      if (res.maxRatio >= 1) {
        const id = res.maxRatioId, mr = res.members.get(id);
        this.broken.set(id, { mode: mr.mode, ratio: mr.ratio, carX: this.carX, N: mr.N });
        this.recordPeak(id, mr);
        this.maxRatio = Math.max(this.maxRatio, mr.ratio);
        this.events.push({ type: 'break', memberId: id, mode: mr.mode, ratio: mr.ratio, carX: this.carX, N: mr.N });
        continue;
      }
      this.current = res;
      for (const [id, mr] of res.members) this.recordPeak(id, mr);
      if (res.maxRatio > this.maxRatio) { this.maxRatio = res.maxRatio; this.maxRatioId = res.maxRatioId; }
      this.maxDisp = Math.max(this.maxDisp, res.maxDisp);
      if (gap) { this.startCarFall(); }
      return;
    }
  }

  finish(outcome) {
    this.phase = 'done';
    this.outcome = outcome;
  }

  // ---------- 表示用の位置 ----------
  /** 節点の表示位置（変形を拡大表示） */
  nodePositions(scale) {
    const d = this.design;
    const pos = new Map();
    if (this.particles) {
      for (const [id, p] of this.particles) pos.set(id, [p.x, p.y]);
      for (const n of d.nodes) if (!pos.has(n.id)) pos.set(n.id, [n.x, n.y]);
      return pos;
    }
    const disp = this.current?.disp;
    for (const n of d.nodes) {
      const u = disp?.get(n.id) || [0, 0];
      pos.set(n.id, [n.x + u[0] * scale, n.y + u[1] * scale]);
    }
    return pos;
  }

  /** 車の表示姿勢 */
  carPose(pos) {
    if (this.carX === null) return null;
    if (this.carBody) return { x: this.carBody.x, y: this.carBody.y, angle: this.carBody.angle };
    const d = this.design, v = this.vehicle;
    const ex = this.excluded();
    const yAt = x => {
      if (x <= 0 || x >= d.span) return 0;
      const r = roadAt(d, x, ex);
      if (!r) return 0;
      const a = pos.get(r.member.a), b = pos.get(r.member.b);
      return a[1] + (b[1] - a[1]) * r.t;
    };
    const yf = yAt(this.carX + v.wb / 2), yr = yAt(this.carX - v.wb / 2);
    return { x: this.carX, y: (yf + yr) / 2, angle: Math.atan2(yf - yr, v.wb) };
  }

  // ---------- 崩壊（簡易物理：XPBD法） ----------
  // 崩壊の様子を見せるための演出用の計算。部材はわずかに伸び縮みでき、
  // 大きく変形した部材（ひずみ5%超）はその場で破断する。
  startCollapse(outcome) {
    const d = this.design;
    const pos = this.nodePositions(this.displayScale);
    const pose = this.carPose(pos);
    const ex = this.excluded();
    this.particles = new Map();
    for (const m of d.members) {
      for (const id of [m.a, m.b]) {
        if (this.particles.has(id)) continue;
        const n = getNode(d, id);
        const [x, y] = pos.get(id);
        const jitter = n.support ? 0 : (Math.random() - 0.5) * 0.03;
        this.particles.set(id, { id, x: x + jitter, y, px: x, py: y, support: n.support });
      }
    }
    this.links = d.members.filter(m => !ex.has(m.id)).map(m => {
      const a = this.particles.get(m.a), b = this.particles.get(m.b);
      return { m, a, b, rest: Math.hypot(b.x - a.x, b.y - a.y), lambda: 0 };
    });
    // 車が乗っている道路部材に追従させる（橋の上に車軸があるとき）
    this.carAttach = null;
    const v = this.vehicle;
    const onBridge = pose && this.carX + v.wb / 2 > 0 && this.carX - v.wb / 2 < d.span;
    if (onBridge) {
      const x = Math.min(Math.max(this.carX, 0.05), d.span - 0.05);
      const r = roadAt(d, x, ex);
      if (r) this.carAttach = { member: r.member, a: this.particles.get(r.member.a), b: this.particles.get(r.member.b), t: r.t };
    }
    this.carBody = pose ? { x: pose.x, y: pose.y, angle: pose.angle, vx: 0, vy: 0, inWater: false, free: false } : null;
    if (this.carBody && onBridge && !this.carAttach) this.carBody.free = true;
    this.phase = 'collapsing';
    this.outcome = outcome;
    this.collapseTime = 0;
  }

  startCarFall() {
    // 道路が途切れていて車が落ちる（橋自体は残る）
    const pos = this.nodePositions(this.displayScale);
    const pose = this.carPose(pos);
    this.gapHit = true;
    this.carBody = { x: pose.x, y: pose.y, angle: pose.angle, vx: this.cond.speed, vy: 0, free: true, inWater: false };
    this.phase = 'collapsing';
    this.outcome = 'fell';
    this.collapseTime = 0;
  }

  physicsStep(dt) {
    const tr = terrain(this.design.span);
    this.collapseTime += dt;
    const sub = 8, h = Math.min(dt, 1 / 30) / sub;
    const COMPLIANCE = 1e-3, BREAK_STRAIN = 0.03;
    const carAcc = G * Math.min(30, this.weightT) * 0.5;
    for (let s = 0; s < sub; s++) {
      if (this.particles) {
        const att = this.carAttach && !this.carBody?.free ? this.carAttach : null;
        for (const p of this.particles.values()) {
          if (p.support) continue;
          const vx = (p.x - p.px) * 0.996, vy = (p.y - p.py) * 0.996;
          p.px = p.x; p.py = p.y;
          let ay = -G;
          if (att) { if (p === att.a) ay -= carAcc * (1 - att.t); if (p === att.b) ay -= carAcc * att.t; }
          p.x += vx; p.y += vy + ay * h * h;
        }
        const at = COMPLIANCE / (h * h);
        for (const l of this.links) l.lambda = 0;
        for (let it = 0; it < 6; it++) {
          for (const l of this.links) {
            if (l.broken) continue;
            const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y;
            const dist = Math.hypot(dx, dy) || 1e-9;
            const wa = l.a.support ? 0 : 1, wb = l.b.support ? 0 : 1;
            if (wa + wb === 0) continue;
            const C = dist - l.rest;
            const dl = (-C - at * l.lambda) / (wa + wb + at);
            l.lambda += dl;
            const nx = dx / dist, ny = dy / dist;
            l.a.x -= nx * dl * wa; l.a.y -= ny * dl * wa;
            l.b.x += nx * dl * wb; l.b.y += ny * dl * wb;
          }
        }
        for (const l of this.links) {
          if (l.broken) continue;
          const strain = (Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y) - l.rest) / l.rest;
          if (Math.abs(strain) > BREAK_STRAIN) {
            l.broken = true;
            const mode = strain > 0 ? 'tension' : 'crush';
            this.broken.set(l.m.id, { mode, ratio: Infinity, carX: this.carX, N: 0, during: true });
            this.events.push({ type: 'break', memberId: l.m.id, mode, ratio: Infinity, carX: this.carX, N: 0, during: true });
            if (this.carAttach && l.m.id === this.carAttach.member.id && this.carBody) this.carBody.free = true;
          }
        }
        for (const p of this.particles.values()) {
          if (p.support) continue;
          if (p.y < tr.waterY) { p.y = tr.waterY; p.px = p.x - (p.x - p.px) * 0.5; p.py = p.y; }
          if (tr.isInsideRock(p.x, p.y, 0)) {
            if (p.x < this.design.span / 2) p.x = tr.leftFaceX(Math.min(p.y, 0)); else p.x = tr.rightFaceX(Math.min(p.y, 0));
            p.px = p.x;
          }
        }
      }
      // 車
      const c = this.carBody;
      if (!c) continue;
      if (this.carAttach && !c.free) {
        const { a, b, t } = this.carAttach;
        const nx = a.x + (b.x - a.x) * t, ny = a.y + (b.y - a.y) * t;
        c.vx = (nx - c.x) / h; c.vy = (ny - c.y) / h;
        c.x = nx; c.y = ny; c.angle = Math.atan2(b.y - a.y, b.x - a.x);
        if (Math.abs(c.angle) > 0.6) c.free = true; // 傾きすぎて滑り落ちる
      } else if (c.free) {
        if (c.inWater) { c.vy = -0.6; c.vx *= 0.9; }
        else c.vy -= G * h;
        c.x += c.vx * h; c.y += c.vy * h;
        c.angle += (c.vx >= 0 ? -1 : 1) * 1.2 * h;
        if (c.y < tr.waterY && !c.inWater) { c.inWater = true; c.vx *= 0.3; }
        if (c.y < tr.waterY - 2.5) { c.y = tr.waterY - 2.5; c.vy = 0; c.vx = 0; }
        // 崖の上に落ちたら止まる
        if (c.y < 0 && (c.x < 0 || c.x > this.design.span) && !c.inWater && c.y > -0.5) { c.y = 0; c.vy = 0; c.vx = 0; }
      }
    }
    if (this.collapseTime > 5) this.finish(this.outcome);
  }
}
