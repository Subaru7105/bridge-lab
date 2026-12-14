// 依頼（ミッション）の採点。UI や描画には依存しない。
// 数値は授業用のかんたんな目安で、実際の橋の安全や寿命を保証するものではない。
import { MATERIALS, VEHICLES, MISSIONS } from './data.js';
import { designStats, getNode } from './model.js';
import { estimateLimit, demandRatios } from './sim.js';

export function getMission(id) { return MISSIONS.find(m => m.id === id) || null; }
export function missionVehicle(m) { return VEHICLES.find(v => v.id === m.vehicle); }
/** 依頼書の条件（走行スピードは見た目だけなので含めない） */
export function missionCond(m) { return { rain: m.rain, wind: m.wind, windDir: m.windDir }; }

const clamp01 = v => Math.max(0, Math.min(1, v));

/** チャレンジの依頼か */
export function isChallenge(m) { return m.tier === 'challenge'; }
/** チャレンジに挑戦できるか（基本の最後の依頼で★1以上） */
export function challengeUnlocked(progress) {
  const last = MISSIONS.filter(m => !isChallenge(m)).at(-1);
  return (progress?.[last.id]?.stars || 0) >= 1;
}
/** 依頼で使える材料 */
export function allowedMaterials(m) { return m?.rules?.materials || Object.keys(MATERIALS); }

/** 依頼の縛りを設計に当てはめる（崖の上の支点を使えなくする） */
export function applyMissionRules(d, m) {
  if (m?.rules?.topSupportsOff) for (const id of ['L1', 'R1']) { const n = getNode(d, id); if (n) n.support = null; }
  return d;
}

/**
 * 依頼の縛りを守れているか。帯と採点で使う。
 * 戻り値: [{ key, ok, text（いまの状態）, rule（縛りの説明） }]
 */
export function ruleChecks(d, m) {
  const r = m?.rules || {};
  const out = [];
  if (r.materials) {
    const bad = d.members.filter(x => !r.materials.includes(x.mat)).length;
    const names = r.materials.map(k => MATERIALS[k].name).join('・');
    out.push({ key: 'materials', ok: bad === 0, rule: `材料は${names}だけ`, text: bad ? `使えない材料が ${bad} 本` : `${names}だけ` });
  }
  if (r.maxMass) {
    const mass = designStats(d).mass;
    out.push({ key: 'mass', ok: mass <= r.maxMass, rule: `総重量 ${r.maxMass} kg 以下`, text: `${Math.round(mass)} / ${r.maxMass} kg` });
  }
  if (r.maxMembers) {
    const n = d.members.length;
    out.push({ key: 'members', ok: n <= r.maxMembers, rule: `部材 ${r.maxMembers} 本以下`, text: `${n} / ${r.maxMembers} 本` });
  }
  if (r.topSupportsOff) {
    const ok = ['L1', 'R1'].every(id => !getNode(d, id)?.support);
    out.push({ key: 'supports', ok, rule: '崖の上の支点は使えない', text: ok ? '中腹の支点で支える' : '上の支点を使っている' });
  }
  return out;
}

/**
 * 耐用年数の目安。部材ごとに「材料の基本年数 × 雨の影響 × 力の余裕」を出し、いちばん短い部材で橋全体が決まる。
 * - 雨の影響：雨（kN/m）が 2 以上で最大。rainSens の割合だけ短くなる
 * - 力の余裕：負荷率 50% 以下なら影響なし。100% で半分になる（いつも大きな力がかかる部材は早く傷む）
 * ratios: 部材ID → 車が渡るあいだの最大負荷率
 */
export function serviceLife(d, cond, ratios) {
  const wet = clamp01((cond.rain || 0) / 2);
  let years = Infinity, memberId = null;
  const perMember = new Map();
  for (const m of d.members) {
    const mat = MATERIALS[m.mat];
    const r = ratios.get(m.id) ?? 0;
    const fRain = 1 - mat.rainSens * wet;
    const fStress = r <= 0.5 ? 1 : Math.max(0.5, 1 - (r - 0.5));
    const y = mat.life * fRain * fStress;
    perMember.set(m.id, y);
    if (y < years) { years = y; memberId = m.id; }
  }
  return { years: d.members.length ? years : 0, memberId, perMember };
}

/** 各項目の得点の割合（0〜1） */
export function safetyRate(sf) { return clamp01(sf - 1); }                     // 安全率 1.0 → 0、2.0 以上 → 満点
export function costRate(cost, budget) {
  if (cost > budget) return 0;
  return 0.2 + 0.8 * clamp01((1 - cost / budget) / 0.4);                       // 予算ちょうど → 2割、予算の60%以下 → 満点
}
export function lifeRate(years, want) {
  const x = years / want;
  if (x < 1) return 0.3 * clamp01(x);                                          // 希望に届かなければ大きく減点
  return 0.6 + 0.4 * clamp01((x - 1) / 0.5);                                   // 希望ちょうど → 6割、1.5倍以上 → 満点
}

/** 受け取ってもらえた橋の点数 → ★の数 */
export function starsFor(total) { return total >= 85 ? 3 : total >= 65 ? 2 : 1; }

/**
 * 提出された橋を依頼主が評価する。
 * outcome: テスト走行の結果（success / damaged / collapsed / fell / unstable）
 */
export function evaluateSubmission(d, mission, outcome, opts = { buckling: true }) {
  const vehicle = missionVehicle(mission);
  const cond = missionCond(mission);
  const st = designStats(d);
  const crossed = outcome === 'success' || outcome === 'damaged';
  const reasons = [];
  if (!crossed) reasons.push('車が橋を渡りきれていません。');
  if (st.cost > mission.budget) reasons.push(`予算（${mission.budget} 万円）をこえています（${st.cost.toFixed(1)} 万円）。`);
  for (const c of ruleChecks(d, mission)) if (!c.ok) reasons.push(`「${c.rule}」を守れていません（${c.text}）。`);

  const lim = estimateLimit(d, cond, vehicle, opts);
  const dem = demandRatios(d, cond, vehicle, vehicle.t, opts);
  const sf = lim.ok ? lim.limitT / vehicle.t : 0;
  const life = dem.ok ? serviceLife(d, cond, dem.ratios) : { years: 0, memberId: null };
  const metrics = {
    sf, limitT: lim.ok ? lim.limitT : 0, weakMemberId: lim.ok ? lim.memberId : null,
    cost: st.cost, budget: mission.budget, mass: st.mass,
    life: life.years, want: mission.life, lifeMemberId: life.memberId,
  };
  const accepted = reasons.length === 0;
  const w = mission.weights;
  const rates = { safety: safetyRate(sf), cost: costRate(st.cost, mission.budget), life: lifeRate(life.years, mission.life) };
  const scores = accepted
    ? { safety: Math.round(w.safety * rates.safety), cost: Math.round(w.cost * rates.cost), life: Math.round(w.life * rates.life) }
    : { safety: 0, cost: 0, life: 0 };
  const total = scores.safety + scores.cost + scores.life;
  const stars = accepted ? starsFor(total) : 0;
  return { accepted, reasons, metrics, rates, scores, total, stars, comments: comments(mission, accepted, reasons, metrics, rates, outcome) };
}

/** 依頼主のコメント（ほめる所と、次に直すとよい所） */
function comments(mission, accepted, reasons, mt, rates, outcome) {
  if (!accepted) return [`申し訳ないけれど、この橋は受け取れません。${reasons.join('')}`, '条件を満たすように直して、もう一度提出してください。'];
  const out = [];
  const items = [
    { key: 'safety', w: mission.weights.safety, good: `安全率 ${mt.sf.toFixed(1)} 倍。これなら安心して通れます。`, bad: outcome === 'damaged' ? '走行中に部材が壊れました。これでは毎日は使えません。' : `安全率が ${mt.sf.toFixed(1)} 倍で、余裕が少ないのが心配です。力が集中する部材を補強できませんか？` },
    { key: 'cost', w: mission.weights.cost, good: `${mt.cost.toFixed(1)} 万円。予算内でしっかりおさえてくれて助かります。`, bad: `${mt.cost.toFixed(1)} 万円。もう少し安くできませんか？ 力のかからない部材を安い材料にする手もあります。` },
    { key: 'life', w: mission.weights.life, good: `耐用年数は約 ${Math.round(mt.life)} 年。長く使えますね。`, bad: mt.life < mt.want ? `耐用年数が約 ${Math.round(mt.life)} 年で、希望の ${mt.want} 年に届きません。雨に強い材料や、力に余裕のある部材にしてみてください。` : `耐用年数は約 ${Math.round(mt.life)} 年。もう少し長もちすると、もっとうれしいです。` },
  ];
  const sorted = [...items].sort((a, b) => rates[b.key] - rates[a.key]);
  const best = sorted[0], worst = sorted[sorted.length - 1];
  if (rates[best.key] >= 0.6) out.push(best.good);
  if (rates[worst.key] < 0.8) out.push(worst.bad);
  else out.push('どの点もよくできています。ありがとうございます！');
  return out;
}
