// 計算ロジックの検証（node tests/solver.test.mjs で実行）
import assert from 'node:assert/strict';
import { analyze } from '../js/solver.js';
import { MATERIALS, VEHICLES, G, MISSIONS, SPANS, memberProps } from '../js/data.js';
import { presetDesign, PRESETS, presetChoices, designStats, roadCoverage, emptyDesign, addNode, addMember, memberLength, getNode, isValidPosition, roadComplete } from '../js/model.js';
import { planFreehand, applyFreehand, attachPoint } from '../js/freehand.js';
import { makeCode, readCode, CODE_LENGTH } from '../js/handoff.js';
import { staticCheck, estimateLimit, demandRatios, Simulation, structureOf, explainUnstable } from '../js/sim.js';
import {
  evaluateSubmission, serviceLife, missionVehicle, safetyRate, costRate, lifeRate,
  isChallenge, challengeUnlocked, applyMissionRules,
} from '../js/mission.js';
import { getAnswer, answerDesign, answerUnlocked, beatsAnswer, hasCrown, isPlainSample, checkTeacherCode } from '../js/answers.js';
const getNodeSupport = (d, id) => getNode(d, id).support;
import { buildLoads } from '../js/loads.js';
import { STORIES, getStory } from '../js/stories.js';

let pass = 0;
function test(name, fn) {
  try { fn(); pass++; console.log('  ok  ', name); }
  catch (e) { console.log('  FAIL', name); console.log(e); process.exitCode = 1; }
}
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} ≠ ${b} (±${tol})`);

console.log('■ 理論解との比較');
test('軸方向に引っぱった1本の部材: 変位 = PL/EA', () => {
  const P = 50, L = 4, mat = MATERIALS.steel;
  const st = {
    nodes: [{ id: 'a', x: 0, y: 0, support: 'pin' }, { id: 'b', x: L, y: 0, support: 'roller' }],
    members: [{ id: 'm', a: 'a', b: 'b', mat: 'steel' }],
  };
  const r = analyze(st, new Map([['b', [P, 0]]]), {});
  assert.ok(r.ok);
  close(r.disp.get('b')[0], P * L / (mat.E * mat.A), 1e-12, 'ux');
  close(r.members.get('m').N, P, 1e-9, 'N');
});

test('2本の斜め部材（三角形）: N = -P / (2 sinθ)', () => {
  const P = 100;
  const st = {
    nodes: [{ id: 'a', x: 0, y: 0, support: 'pin' }, { id: 'b', x: 4, y: 0, support: 'pin' }, { id: 'c', x: 2, y: 3, support: null }],
    members: [{ id: 'ac', a: 'a', b: 'c', mat: 'wood' }, { id: 'bc', a: 'b', b: 'c', mat: 'wood' }],
  };
  const r = analyze(st, new Map([['c', [0, -P]]]), {});
  const sin = 3 / Math.hypot(2, 3);
  close(r.members.get('ac').N, -P / (2 * sin), 1e-6);
  close(r.members.get('bc').N, -P / (2 * sin), 1e-6);
  // 支点反力の合計 = 荷重
  const Ry = [...r.reactions.values()].reduce((s, v) => s + v[1], 0);
  close(Ry, P, 1e-6, '反力');
});

test('静定トラス（ワーレン、片側ローラー）の部材力が節点法と一致', () => {
  // 支間 8 m、高さ 2 m の小さな三角形2つ。中央下に P
  const st = {
    nodes: [
      { id: 'A', x: 0, y: 0, support: 'pin' }, { id: 'B', x: 4, y: 0 }, { id: 'C', x: 8, y: 0, support: 'roller' },
      { id: 'D', x: 2, y: 2 }, { id: 'E', x: 6, y: 2 },
    ],
    members: [
      { id: 'AB', a: 'A', b: 'B', mat: 'steel' }, { id: 'BC', a: 'B', b: 'C', mat: 'steel' },
      { id: 'DE', a: 'D', b: 'E', mat: 'steel' },
      { id: 'AD', a: 'A', b: 'D', mat: 'steel' }, { id: 'DB', a: 'D', b: 'B', mat: 'steel' },
      { id: 'BE', a: 'B', b: 'E', mat: 'steel' }, { id: 'EC', a: 'E', b: 'C', mat: 'steel' },
    ],
  };
  const P = 60;
  const r = analyze(st, new Map([['B', [0, -P]]]), {});
  // 反力 P/2。節点A: AD の鉛直成分 = -P/2 → N_AD = -(P/2)/sin45
  close(r.members.get('AD').N, -(P / 2) / Math.SQRT1_2, 1e-6, 'AD');
  // 上弦 DE: 断面切断 M_B = (P/2)*4 = 2P → N_DE = -M/h = -P
  close(r.members.get('DE').N, -P, 1e-6, 'DE');
  // 下弦 AB: 節点A 水平: N_AB + N_AD cos45 = 0
  close(r.members.get('AB').N, P / 2, 1e-6, 'AB');
});

console.log('■ 不安定な構造の検出');
test('四角形（斜材なし）は不安定と判定', () => {
  const st = {
    nodes: [{ id: 'a', x: 0, y: 0, support: 'pin' }, { id: 'b', x: 4, y: 0, support: 'pin' }, { id: 'c', x: 4, y: 3 }, { id: 'd', x: 0, y: 3 }],
    members: [{ id: '1', a: 'a', b: 'd', mat: 'wood' }, { id: '2', a: 'd', b: 'c', mat: 'wood' }, { id: '3', a: 'c', b: 'b', mat: 'wood' }],
  };
  const r = analyze(st, new Map([['c', [1, 0]]]), {});
  assert.equal(r.ok, false); assert.equal(r.kind, 'unstable');
});
test('四角形に斜材を1本足すと安定', () => {
  const st = {
    nodes: [{ id: 'a', x: 0, y: 0, support: 'pin' }, { id: 'b', x: 4, y: 0, support: 'pin' }, { id: 'c', x: 4, y: 3 }, { id: 'd', x: 0, y: 3 }],
    members: [{ id: '1', a: 'a', b: 'd', mat: 'wood' }, { id: '2', a: 'd', b: 'c', mat: 'wood' }, { id: '3', a: 'c', b: 'b', mat: 'wood' }, { id: '4', a: 'a', b: 'c', mat: 'wood' }],
  };
  assert.equal(analyze(st, new Map([['c', [1, 0]]]), {}).ok, true);
});
test('一直線の道路だけ（途中に節点）は不安定', () => {
  const d = presetDesign('deck', 20);
  assert.equal(staticCheck(d, { rain: 0, wind: 0 }, {}).ok, false);
});
test('孤立した節点があっても計算できる（無視される）', () => {
  const d = presetDesign('warren', 20);
  addNode(d, 5, 6);
  const r = staticCheck(d, { rain: 0, wind: 0 }, {});
  assert.equal(r.ok, true);
  assert.equal(r.isolated.length, 1);
});

console.log('■ 荷重');
test('自重＋雨: 鉛直反力の合計 = 全荷重', () => {
  const d = presetDesign('warren', 20);
  const st = structureOf(d);
  const cond = { rain: 2, wind: 0 };
  const F = buildLoads(d, st.members, cond, []);
  const total = [...F.values()].reduce((s, f) => s + f[1], 0);
  const expected = -(designStats(d).mass * G / 1000 + 2 * 20);
  close(total, expected, 1e-6, '荷重合計');
  const r = analyze(st, F, {});
  const Ry = [...r.reactions.values()].reduce((s, v) => s + v[1], 0);
  close(Ry, -total, 1e-5, '反力合計');
});
test('風: 水平反力の合計 = 風の力', () => {
  const d = presetDesign('warren', 20);
  const st = structureOf(d);
  const F = buildLoads(d, st.members, { rain: 0, wind: 20 }, []);
  const r = analyze(st, F, {});
  const Rx = [...r.reactions.values()].reduce((s, v) => s + v[0], 0);
  close(Rx, -20, 1e-5);
});

console.log('■ プリセットと学習上の挙動');
const cond0 = { rain: 0, wind: 0, speed: 6 };
for (const p of PRESETS.filter(p => p.id !== 'empty')) {
  for (const mat of Object.keys(MATERIALS)) {
    const d = presetDesign(p.id, 20, mat);
    const st = staticCheck(d, cond0, { buckling: true });
    const lim = estimateLimit(d, cond0, VEHICLES[4], { buckling: true });
    const s = designStats(d);
    console.log(`     ${p.name.padEnd(16, '　')} ${mat.padEnd(6)} 安定:${st.ok ? '○' : '×'} 重量${s.mass.toFixed(0).padStart(6)}kg 費用${s.cost.toFixed(1).padStart(6)}万円 限界:${lim.ok ? lim.limitT.toFixed(1) + 't' : lim.reason}`);
  }
}
test('ワーレン木材: 軽自動車は渡れて、大型ダンプでは壊れる', () => {
  const d = presetDesign('warren', 20, 'wood');
  const lim = estimateLimit(d, cond0, VEHICLES[0], { buckling: true });
  assert.ok(lim.ok && lim.limitT > 1 && lim.limitT < 30, `限界 ${lim.limitT}`);
});
test('材料を鉄にすると限界重量が上がる', () => {
  const a = estimateLimit(presetDesign('warren', 20, 'wood'), cond0, VEHICLES[4], { buckling: true });
  const b = estimateLimit(presetDesign('warren', 20, 'steel'), cond0, VEHICLES[4], { buckling: true });
  assert.ok(b.limitT > a.limitT);
});
test('座屈を考慮すると限界重量は下がる（または同じ）', () => {
  const d = presetDesign('warren', 20, 'wood');
  const a = estimateLimit(d, cond0, VEHICLES[4], { buckling: true });
  const b = estimateLimit(d, cond0, VEHICLES[4], { buckling: false });
  assert.ok(a.limitT <= b.limitT);
});
test('四角形だけのプリセットは不安定', () => {
  assert.equal(staticCheck(presetDesign('frame', 20), cond0, {}).ok, false);
});
test('道路の途切れを検出', () => {
  const d = presetDesign('warren', 20);
  assert.equal(roadCoverage(d).length, 0);
  d.members = d.members.filter(m => !(m.road && m.a === 'L1'));
  assert.equal(roadCoverage(d).length, 1);
});

console.log('■ シミュレーション（走行・破断・崩壊）');
function runSim(d, vehicle, t, cond = cond0) {
  const sim = new Simulation();
  sim.start(d, cond, vehicle, t, { buckling: true }, 50);
  for (let i = 0; i < 4000 && sim.phase !== 'done'; i++) sim.step(1 / 30);
  return sim;
}
test('木材ワーレン＋軽自動車 → 成功', () => {
  const s = runSim(presetDesign('warren', 20, 'wood'), VEHICLES[0], 1);
  assert.equal(s.outcome, 'success');
  assert.ok(s.maxRatio > 0 && s.maxRatio < 1);
});
test('木材ワーレン＋30t → 部材が破断して崩壊', () => {
  const s = runSim(presetDesign('warren', 20, 'wood'), VEHICLES[7], 30);
  assert.ok(s.broken.size > 0, '破断なし');
  assert.equal(s.outcome, 'collapsed');
});
test('鉄ワーレン＋30t → 成功', () => {
  const s = runSim(presetDesign('warren', 20, 'steel'), VEHICLES[7], 30);
  assert.equal(s.outcome, 'success', `maxRatio ${s.maxRatio}`);
});
test('重さを変えると最大負荷率が変わる', () => {
  const a = runSim(presetDesign('warren', 20, 'steel'), VEHICLES[3], 4);
  const b = runSim(presetDesign('warren', 20, 'steel'), VEHICLES[3], 12);
  assert.ok(b.maxRatio > a.maxRatio);
});
test('雨・風を強くすると最大負荷率が変わる', () => {
  const a = runSim(presetDesign('warren', 20, 'steel'), VEHICLES[3], 4);
  const b = runSim(presetDesign('warren', 20, 'steel'), VEHICLES[3], 4, { ...cond0, rain: 4, wind: 30 });
  assert.ok(b.maxRatio > a.maxRatio);
});
test('道路が途切れていると車が落ちる', () => {
  const d = presetDesign('warren', 20, 'steel');
  const mid = d.members.find(m => m.road && m.a !== 'L1' && m.b !== 'R1');
  mid.road = false;
  const s = runSim(d, VEHICLES[0], 1);
  assert.equal(s.outcome, 'fell');
});
test('不安定な構造 → unstable（破損とは区別）', () => {
  const s = runSim(presetDesign('frame', 20), VEHICLES[0], 1);
  assert.equal(s.outcome, 'unstable');
  assert.equal(s.events.filter(e => !e.during).length, 0, '静的計算での破断はないはず');
});

console.log('■ 依頼の採点・耐用年数');
test('依頼データ：谷の幅・車がそろっていて、配点の合計が100', () => {
  assert.equal(MISSIONS.length, 10);
  assert.deepEqual(MISSIONS.map(m => m.level), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(MISSIONS.filter(isChallenge).length, 5, 'チャレンジは Lv6〜10');
  for (const m of MISSIONS) {
    assert.ok(m.budget > 0, m.id + ' budget');
    assert.ok(SPANS.includes(m.span), m.id + ' span');
    assert.ok(missionVehicle(m), m.id + ' vehicle');
    assert.equal(m.weights.safety + m.weights.cost + m.weights.life, 100, m.id + ' weights');
  }
});
test('負荷率：限界重量の車を載せると、最大負荷率がちょうど 100%', () => {
  const d = presetDesign('warren', 20, 'wood'), v = VEHICLES[0], cond = { rain: 0, wind: 0, windDir: 'right' };
  const lim = estimateLimit(d, cond, v, { buckling: true });
  const dem = demandRatios(d, cond, v, lim.limitT, { buckling: true });
  close(Math.max(...dem.ratios.values()), 1, 1e-6, 'max ratio');
});
test('耐用年数：力に余裕があり雨がなければ材料の基本年数。雨と大きな力で短くなる', () => {
  const d = presetDesign('warren', 20, 'steel');
  const low = new Map(d.members.map(m => [m.id, 0.3]));
  close(serviceLife(d, { rain: 0 }, low).years, MATERIALS.steel.life, 1e-9);
  close(serviceLife(d, { rain: 2 }, low).years, MATERIALS.steel.life * (1 - MATERIALS.steel.rainSens), 1e-9);
  const hi = new Map(low); hi.set(d.members[3].id, 1.0);
  const r = serviceLife(d, { rain: 0 }, hi);
  close(r.years, MATERIALS.steel.life * 0.5, 1e-9, '負荷率100%で半分');
  assert.equal(r.memberId, d.members[3].id, 'いちばん短い部材で決まる');
  // カーボンは雨の影響を受けない
  const c = presetDesign('warren', 20, 'cfrp');
  close(serviceLife(c, { rain: 2 }, new Map()).years, MATERIALS.cfrp.life, 1e-9);
});
test('得点の割合：安全率2倍・予算の60%・希望の1.5倍で満点、希望に届かないと大きく減点', () => {
  close(safetyRate(2), 1, 1e-9); close(safetyRate(1), 0, 1e-9); close(safetyRate(1.5), 0.5, 1e-9);
  close(costRate(60, 100), 1, 1e-9); close(costRate(100, 100), 0.2, 1e-9); assert.equal(costRate(101, 100), 0);
  close(lifeRate(45, 30), 1, 1e-9); close(lifeRate(30, 30), 0.6, 1e-9); assert.ok(lifeRate(29, 30) < 0.3);
});
test('採点：渡れない・予算オーバーは受け取らない（0点）', () => {
  const m = MISSIONS[0];
  const ng = evaluateSubmission(presetDesign('pratt', m.span, 'wood'), m, 'collapsed');
  assert.equal(ng.accepted, false); assert.equal(ng.total, 0); assert.equal(ng.stars, 0);
  const over = evaluateSubmission(presetDesign('pratt', m.span, 'cfrp'), m, 'success');
  assert.equal(over.accepted, false); assert.ok(over.reasons.join('').includes('予算'));
});
test('採点：Lv1 は木材のプラットトラスで★3、Lv2 は雨のため木材だと耐用年数が足りない', () => {
  const r1 = evaluateSubmission(presetDesign('pratt', 12, 'wood'), MISSIONS[0], 'success');
  assert.ok(r1.accepted); assert.equal(r1.stars, 3, JSON.stringify(r1.scores));
  const r2 = evaluateSubmission(presetDesign('warren', 16, 'wood'), MISSIONS[1], 'success');
  assert.ok(r2.metrics.life < MISSIONS[1].life, '木材なのに希望年数に届いている');
  const r2g = evaluateSubmission(presetDesign('warren', 16, 'glulam'), MISSIONS[1], 'success');
  assert.ok(r2g.scores.life > r2.scores.life, '集成材のほうが耐用年数の点が高いはず');
});
test('採点：Lv3〜5 は全部を鉄にすると予算オーバーか、コストの点が低い（材料の使い分けが必要）', () => {
  for (const m of MISSIONS.slice(2, 5)) {
    const r = evaluateSubmission(presetDesign('warren', m.span, 'steel'), m, 'success');
    assert.ok(!r.accepted || r.rates.cost < 0.5, `${m.id}: ${JSON.stringify(r.rates)}`);
  }
});

console.log('■ チャレンジ（Lv6〜10）');
const mission = id => MISSIONS.find(m => m.id === id);
/** 等間隔のワーレントラス（n 区間・高さ h） */
function warrenN(span, n, h, mat) {
  const d = emptyDesign(span), p = span / n;
  const b = ['L1']; for (let i = 1; i < n; i++) b.push(addNode(d, i * p, 0)); b.push('R1');
  for (let i = 0; i < n; i++) addMember(d, b[i], b[i + 1], mat, true);
  const t = []; for (let i = 0; i < n; i++) t.push(addNode(d, (i + 0.5) * p, h));
  for (let i = 0; i < n - 1; i++) addMember(d, t[i], t[i + 1], mat);
  for (let i = 0; i < n; i++) { addMember(d, b[i], t[i], mat); addMember(d, t[i], b[i + 1], mat); }
  return d;
}
/** 安全率2倍・希望年数を満たすまで、いちばん弱い部材から順に材料を格上げする（解けることの確認用） */
function upgradeUntilOk(d, m, path) {
  const cond = { rain: m.rain, wind: m.wind, windDir: m.windDir }, v = missionVehicle(m);
  for (let it = 0; it < 300; it++) {
    const r = evaluateSubmission(d, { ...m, budget: 1e9, rules: {} }, 'success');
    if (r.metrics.sf >= 2 && r.metrics.life >= m.life) return d;
    const id = r.metrics.sf < 2 ? r.metrics.weakMemberId : r.metrics.lifeMemberId;
    const up = x => { const i = path.indexOf(x.mat); if (i < path.length - 1) { x.mat = path[i + 1]; return true; } return false; };
    if (!up(d.members.find(x => x.id === id))) {
      const dem = demandRatios(d, cond, v, v.t, { buckling: true }).ratios;
      const c = d.members.filter(x => path.indexOf(x.mat) < path.length - 1).sort((a, b) => dem.get(b.id) - dem.get(a.id))[0];
      if (!c) return d; up(c);
    }
  }
  return d;
}
test('チャレンジは Lv5 で★1以上をとると挑戦できる', () => {
  assert.equal(challengeUnlocked({}), false);
  assert.equal(challengeUnlocked({ quarry: { best: 40, stars: 1 } }), true);
  assert.equal(challengeUnlocked({ farm: { best: 90, stars: 3 } }), false);
});
test('縛りを守らないと受け取ってもらえない（材料・重さ・本数・支点）', () => {
  const r6 = evaluateSubmission(presetDesign('pratt', 20, 'steel'), mission('resort'), 'success');
  assert.ok(!r6.accepted && r6.reasons.join('').includes('材料'), r6.reasons.join(''));
  const r7 = evaluateSubmission(presetDesign('warren', 16, 'steel'), mission('heli'), 'success');
  assert.ok(!r7.accepted && r7.reasons.join('').includes('総重量'), r7.reasons.join(''));
  const r8 = evaluateSubmission(presetDesign('warren', 20, 'glulam'), mission('rush'), 'success');
  assert.ok(!r8.accepted && r8.reasons.join('').includes('本以下'), r8.reasons.join(''));
  const r9 = evaluateSubmission(presetDesign('arch', 24, 'steel'), mission('cliff'), 'success');
  assert.ok(!r9.accepted && r9.reasons.join('').includes('崖の上の支点'), r9.reasons.join(''));
});
test('Lv9：崖の上の支点が使えないと、中腹の支点に1本ずつのアーチは不安定。2本ずつつなぐと安定する', () => {
  const m = mission('cliff');
  const d = applyMissionRules(presetDesign('arch', 24, 'steel'), m);
  assert.equal(getNodeSupport(d, 'L1'), null);
  assert.equal(staticCheck(d, { rain: 0, wind: 0 }, { buckling: true }).ok, false);
  const deck = d.members.filter(x => x.road);
  addMember(d, 'L2', deck[0].b, 'steel'); addMember(d, 'R2', deck[deck.length - 1].a, 'steel');
  assert.equal(staticCheck(d, { rain: 0, wind: 0 }, { buckling: true }).ok, true);
});
test('チャレンジはどれも、工夫すれば受け取ってもらえて★2以上がとれる', () => {
  const solutions = {
    resort: () => upgradeUntilOk(warrenN(20, 3, 4, 'wood'), mission('resort'), ['wood', 'glulam']),
    heli: () => {
      // 集成材だけだと重すぎる。長い部材から順にカーボンへ替えて軽くする
      const m = mission('heli'), d = presetDesign('pratt', 16, 'glulam');
      const ok = () => { const r = evaluateSubmission(d, { ...m, budget: 1e9, rules: {} }, 'success'); return r.metrics.sf >= 2 && r.metrics.life >= m.life; };
      for (const x of [...d.members].sort((a, b) => memberLength(d, b) - memberLength(d, a))) {
        if (designStats(d).mass <= m.rules.maxMass) break;
        x.mat = 'cfrp'; if (!ok()) x.mat = 'glulam';
      }
      return d;
    },
    rush: () => upgradeUntilOk(warrenN(20, 3, 3, 'wood'), mission('rush'), ['wood', 'glulam', 'steel']),
    cliff: () => {
      const d = applyMissionRules(presetDesign('arch', 24, 'wood'), mission('cliff'));
      const deck = d.members.filter(x => x.road);
      addMember(d, 'L2', deck[0].b, 'wood'); addMember(d, 'R2', deck[deck.length - 1].a, 'wood');
      return upgradeUntilOk(d, mission('cliff'), ['wood', 'glulam', 'steel']);
    },
    final: () => upgradeUntilOk(warrenN(28, 7, 5.5, 'wood'), mission('final'), ['wood', 'glulam', 'steel']),
  };
  for (const [id, make] of Object.entries(solutions)) {
    const r = evaluateSubmission(make(), mission(id), 'success');
    assert.ok(r.accepted, `${id}: ${r.reasons.join('')}`);
    assert.ok(r.stars >= 2, `${id}: ${r.total}点 ${JSON.stringify(r.scores)}`);
  }
});

console.log('■ 回答例');
test('回答例はどの依頼も、そのまま受け取ってもらえて 85〜90 点。書いてある点数とも一致する', () => {
  for (const m of MISSIONS) {
    const a = getAnswer(m.id), d = answerDesign(m.id);
    assert.equal(d.members.length, a.road.length + a.members.length, `${m.id}: つなげなかった部材がある`);
    for (const n of d.nodes) assert.ok(n.anchor || isValidPosition(d, n.x, n.y), `${m.id}: 置けない節点 ${n.x},${n.y}`);
    const s = runSim(d, missionVehicle(m), missionVehicle(m).t, { ...cond0, rain: m.rain, wind: m.wind, windDir: m.windDir });
    assert.equal(s.outcome, 'success', m.id);
    const r = evaluateSubmission(d, m, s.outcome);
    assert.ok(r.accepted, `${m.id}: ${r.reasons.join('')}`);
    assert.equal(r.total, a.score, `${m.id}: ${JSON.stringify(r.scores)}`);
    assert.ok(a.score >= 85 && a.score <= 90, `${m.id}: ${a.score}点`);
  }
});
test('回答例は★1以上か先生モードで見られる。同じ点では「回答例ごえ」にならない', () => {
  assert.equal(answerUnlocked({}, 'park'), false);
  assert.equal(answerUnlocked({ park: { best: 40, stars: 1 } }, 'park'), true);
  assert.equal(answerUnlocked({ park: { best: 40, stars: 1 } }, 'farm'), false);
  assert.equal(answerUnlocked({}, 'farm', true), true);
  const s = getAnswer('park').score;
  assert.equal(beatsAnswer('park', s), false); assert.equal(beatsAnswer('park', s + 1), true);
  assert.equal(beatsAnswer('park', undefined), false);
});
test('どの依頼にも、回答例をこえる設計がある（挑戦が成り立つ）', () => {
  // 中腹の支点から道路を直接支える形（部材5本）
  const strut = (span, xs, mat) => {
    const d = emptyDesign(span), [a, b] = xs.map(x => addNode(d, x, 0));
    addMember(d, 'L1', a, mat, true); addMember(d, a, b, mat, true); addMember(d, b, 'R1', mat, true);
    addMember(d, 'L2', a, mat); addMember(d, 'R2', b, mat);
    return d;
  };
  const better = {
    park: () => warrenN(12, 2, 2, 'wood'),
    farm: () => warrenN(16, 2, -1.5, 'glulam'),
    town: () => strut(20, [6.5, 13.5], 'steel'),
    logistics: () => strut(20, [6.5, 13.5], 'steel'),
    quarry: () => warrenN(24, 3, -4, 'steel'),
    resort: () => warrenN(20, 2, -1.5, 'glulam'),
    heli: () => warrenN(16, 2, -1.5, 'glulam'),
    rush: () => warrenN(20, 3, -3, 'glulam'),
    cliff: () => {
      const d = applyMissionRules(warrenN(24, 6, -2.5, 'wood'), mission('cliff'));
      const by = (y, dir) => d.nodes.filter(n => !n.anchor && n.y === y).sort((p, q) => dir * (p.x - q.x))[0].id;
      for (const y of [0, -2.5]) { addMember(d, 'L2', by(y, 1), 'wood'); addMember(d, 'R2', by(y, -1), 'wood'); }
      return upgradeUntilOk(d, mission('cliff'), ['glulam', 'steel']);
    },
    final: () => warrenN(28, 4, 6, 'steel'),
  };
  for (const m of MISSIONS) {
    const d = better[m.id](), r = evaluateSubmission(d, m, 'success');
    const s = runSim(d, missionVehicle(m), missionVehicle(m).t, { ...cond0, rain: m.rain, wind: m.wind, windDir: m.windDir });
    assert.equal(s.outcome, 'success', m.id);
    assert.ok(r.accepted && beatsAnswer(m.id, r.total), `${m.id}: ${r.total}点（回答例 ${getAnswer(m.id).score}点）${r.reasons.join('')}`);
  }
});
const codeCheck = [await checkTeacherCode('　ＡＢＣ ', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'), await checkTeacherCode('abc'), await checkTeacherCode('')];
test('先生用コード：空白・全角・大文字を気にせずくらべ、ちがうコードは通さない', () => {
  assert.deepEqual(codeCheck, [true, false, false]);
});

test('サンプルのまま（材料も1種類）は見分けられる。形か材料を変えれば「工夫あり」。回答例はどれもサンプルと違う', () => {
  for (const p of ['warren', 'pratt', 'howe', 'curved', 'arch']) assert.equal(isPlainSample(presetDesign(p, 12, 'wood')), true, p);
  const mix = presetDesign('pratt', 20, 'glulam'); mix.members[5].mat = 'steel';
  assert.equal(isPlainSample(mix), false);
  const moved = presetDesign('pratt', 20, 'glulam'); moved.nodes.find(n => !n.anchor && n.y > 0).y += 0.5;
  assert.equal(isPlainSample(moved), false);
  assert.equal(isPlainSample(emptyDesign(12)), false);
  for (const m of MISSIONS) assert.equal(isPlainSample(answerDesign(m.id)), false, m.id);
});
test('👑の記録：印があればそれに従い、印を記録する前のデータは点数で決める', () => {
  const s = getAnswer('park').score;
  assert.equal(hasCrown('park', undefined), false);
  assert.equal(hasCrown('park', { best: s + 5, stars: 3 }), true);
  assert.equal(hasCrown('park', { best: s + 5, stars: 3, crown: false }), false);
});
test('道路の完成：端から端までつながったときだけ。急なアーチを道路面で描いただけでは完成にしない', () => {
  assert.equal(roadComplete(emptyDesign(12)), false);
  assert.equal(roadComplete(presetDesign('warren', 12)), true);
  const d = emptyDesign(12), a = addNode(d, 3, 3), b = addNode(d, 9, 3);
  addMember(d, 'L1', a, 'wood', true); addMember(d, a, b, 'wood', true); addMember(d, b, 'R1', 'wood', true);
  assert.equal(roadCoverage(d).length, 0); assert.equal(roadComplete(d), false);
});
test('引っぱり・押し：試験中に負荷率が最大だったときの力の向きが残る', () => {
  const d = presetDesign('warren', 20, 'steel'), s = runSim(d, VEHICLES[5], 14);
  const top = d.members.filter(m => getNode(d, m.a).y > 0 && getNode(d, m.b).y > 0);
  assert.ok(top.length && top.every(m => s.peakN.get(m.id) < 0), '上の横の部材は押されるはず');
  assert.equal(s.peakN.size, d.members.length);
});

console.log('■ 構造サンプルの選び方');
test('ハウトラスは選べない。曲弦トラスはフリー設計だけで選べる', () => {
  const ids = inMission => presetChoices(inMission).map(p => p.id);
  assert.deepEqual(ids(false), ['warren', 'pratt', 'curved', 'arch', 'frame', 'deck', 'empty']);
  assert.deepEqual(ids(true), ['warren', 'pratt', 'arch', 'frame', 'deck', 'empty']);
});
test('曲弦トラス：どの谷の幅でも安定し、中央がいちばん高く、左右対称', () => {
  for (const span of SPANS) {
    const d = presetDesign('curved', span, 'steel');
    assert.ok(staticCheck(d, cond0, { buckling: true }).ok, `${span} m`);
    const top = d.nodes.filter(n => !n.anchor && n.y > 0).sort((a, b) => a.x - b.x);
    assert.ok(Math.max(...top.map(n => n.y)) > top[0].y + 0.5, `${span} m：弓形になっていない`);
    top.forEach((n, i) => close(n.y, top[top.length - 1 - i].y, 1e-6));
    for (const n of top) assert.ok(isValidPosition(d, n.x, n.y));
  }
});
test('曲弦トラス：24 m・28 m の鉄の橋では、プラットより重い車に耐え、コストの差は5%以内', () => {
  for (const span of [24, 28]) {
    const [a, b] = ['pratt', 'curved'].map(id => presetDesign(id, span, 'steel'));
    const [la, lb] = [a, b].map(d => estimateLimit(d, cond0, VEHICLES[4], { buckling: true }).limitT);
    const [ca, cb] = [a, b].map(d => designStats(d).cost);
    console.log(`     ${span} m：限界 ${la.toFixed(1)} t → ${lb.toFixed(1)} t、費用 ${ca.toFixed(0)} → ${cb.toFixed(0)} 万円`);
    assert.ok(lb > la * 1.05 && Math.abs(cb / ca - 1) <= 0.05);
  }
});

console.log('■ コンクリート');
test('引っぱりの強さは押す力の1/10。ほかの材料はどちらも同じ', () => {
  for (const k of Object.keys(MATERIALS)) {
    const p = memberProps(k, 2);
    close(p.capTension / p.capCrush, k === 'concrete' ? 0.1 : 1, 1e-9, k);
  }
});
test('同じ100 kNでも、押すと耐え、引っぱると切れる', () => {
  const run = fx => analyze({
    nodes: [{ id: 'a', x: 0, y: 0, support: 'pin' }, { id: 'b', x: 3, y: 0, support: 'roller' }],
    members: [{ id: 'm', a: 'a', b: 'b', mat: 'concrete' }],
  }, new Map([['b', [fx, 0]]]), {}).members.get('m');
  const push = run(-100), pull = run(100);
  close(push.ratio, 100 / 480, 1e-6); assert.equal(push.mode, 'crush');
  close(pull.ratio, 100 / 48, 1e-6); assert.equal(pull.mode, 'tension');
});
test('難しさ：サンプルを全部コンクリートにしても、どの依頼でも★3はとれない', () => {
  for (const m of MISSIONS) for (const p of PRESETS.filter(p => !['empty', 'deck', 'frame'].includes(p.id))) {
    const d = applyMissionRules(presetDesign(p.id, m.span, 'concrete'), m);
    const ok = runSim(d, missionVehicle(m), missionVehicle(m).t, { ...cond0, rain: m.rain, wind: m.wind, windDir: m.windDir }).outcome;
    const r = evaluateSubmission(d, m, ok);
    assert.ok(r.stars < 3, `${m.id} ${p.id}: ${r.total}点`);
  }
});
test('難しさ：Lv4 の回答例で、アーチ中央の押される部材だけコンクリートにすると点が上がる。ただし95点には届かない', () => {
  const m = mission('logistics'), d = answerDesign('logistics');
  const steels = d.members.filter(x => x.mat === 'steel');
  const gain = steels.map(x => { x.mat = 'concrete'; const t = evaluateSubmission(d, m, 'success').total; x.mat = 'steel'; return t - getAnswer('logistics').score; });
  assert.ok(gain.some(g => g > 0) && gain.some(g => g < 0), gain.join());
  steels.forEach((x, i) => { if (gain[i] > 0) x.mat = 'concrete'; });
  const t = evaluateSubmission(d, m, 'success').total;
  assert.ok(t > getAnswer('logistics').score && t < 95, t + '点');
});

console.log('■ 本物の橋では？');
const SAMPLES = ['warren', 'pratt', 'howe', 'arch'];
test('基本の依頼（Lv1〜5）だけにあり、3つ合わせて150字まで。出典がある', () => {
  for (const m of MISSIONS) {
    const s = getStory(m.id);
    assert.equal(!!s, m.level <= 5, m.id);
    if (!s) continue;
    const n = s.ask.length + s.fact.length + s.next.length;
    assert.ok(n <= 150, `${m.id}: ${n}字`);
    assert.match(s.source, /^https:\/\//);
  }
  assert.equal(Object.keys(STORIES).length, 5);
});
test('「次に試すこと」がそのとおりになる：Lv1 は斜めの部材を1本消すと不安定になる（トラスのサンプル）', () => {
  for (const p of ['warren', 'pratt', 'howe']) {
    const d = presetDesign(p, 12, 'wood');
    const slant = d.members.filter(m => { const a = getNode(d, m.a), b = getNode(d, m.b); return a.x !== b.x && a.y !== b.y; });
    assert.ok(slant.length > 0);
    for (const x of slant) {
      const e = { ...d, members: d.members.filter(y => y !== x) };
      assert.equal(staticCheck(e, cond0, { buckling: true }).ok, false, p);
    }
  }
});
test('「次に試すこと」がそのとおりになる：Lv2 は力の小さい1本を天然木材にしても受け取ってもらえ、橋全体の耐用年数が10年以上縮む', () => {
  const m = mission('farm'), v = missionVehicle(m), cond = { ...cond0, rain: m.rain, wind: m.wind, windDir: m.windDir };
  for (const p of SAMPLES) {
    const d = presetDesign(p, m.span, 'glulam');
    const before = evaluateSubmission(d, m, runSim(d, v, v.t, cond).outcome);
    const r = demandRatios(d, cond, v, v.t, { buckling: true }).ratios;
    d.members.reduce((a, b) => (r.get(b.id) < r.get(a.id) ? b : a)).mat = 'wood';
    const after = evaluateSubmission(d, m, runSim(d, v, v.t, cond).outcome);
    assert.ok(before.accepted && after.accepted, p);
    assert.ok(before.metrics.life - after.metrics.life >= 10, p);
  }
});
test('「次に試すこと」がそのとおりになる：Lv4 はいちばん押される1本をコンクリートにしても渡れ、引っぱられる1本だと壊れる', () => {
  const m = mission('logistics'), v = missionVehicle(m), cond = { ...cond0, rain: m.rain, wind: m.wind, windDir: m.windDir };
  for (const make of [() => answerDesign(m.id), ...SAMPLES.map(p => () => presetDesign(p, m.span, 'steel'))]) {
    const s = runSim(make(), v, v.t, cond);
    const swap = sign => {
      const d = make(), n = x => sign * (s.peakN.get(x.id) ?? 0);
      d.members.reduce((a, b) => (n(b) > n(a) ? b : a)).mat = 'concrete';
      return runSim(d, v, v.t, cond).outcome;
    };
    assert.equal(swap(-1), 'success'); assert.notEqual(swap(1), 'success');
  }
});
test('「次に試すこと」がそのとおりになる：Lv5 は木のサンプルなら、詳細設定の重さ（1〜30 t）の中で壊れる', () => {
  for (const p of SAMPLES) {
    assert.equal(runSim(presetDesign(p, 20, 'wood'), VEHICLES[0], 1).outcome, 'success', p);
    assert.notEqual(runSim(presetDesign(p, 20, 'wood'), VEHICLES[0], 30).outcome, 'success', p);
  }
});

console.log('■ 手描きの区切り方');
/** 線をなぞる。amp: 手ぶれの大きさ [m]。同じ seed なら同じぶれになる */
function trace(points, amp = 0, seed = 1) {
  let r = seed; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 5; i++) rnd();
  const f = [0, 1].map(() => [rnd() * 6.3, 0.5 + rnd(), rnd() * 6.3, 1.5 + rnd()]);
  const path = [];
  for (let i = 1; i < points.length; i++) for (let k = i === 1 ? 0 : 1; k <= 30; k++) path.push([0, 1].map(c => points[i - 1][c] + (points[i][c] - points[i - 1][c]) * k / 30));
  let s = 0;
  return path.map((p, i) => {
    if (i) s += Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]);
    return p.map((v, c) => v + amp * (0.65 * Math.sin(f[c][0] + s * f[c][1]) + 0.35 * Math.sin(f[c][2] + s * f[c][3])));
  });
}
function stroke(d, path, road, mat = 'wood') {
  const anchor = p => d.nodes.find(n => n.anchor && Math.hypot(n.x - p[0], n.y - p[1]) < 1.1)?.id;
  return applyFreehand(d, planFreehand(d, path, { startId: anchor(path[0]), endId: anchor(path.at(-1)) }), mat, road);
}
const deckLine = [[0, 0], [12, 0]], zigzag = [[0, 0], [2, 3], [4, 0], [6, 3], [8, 0], [10, 3], [12, 0]], topLine = [[2, 3], [10, 3]];
test('道路・ジグザグ・上の横線の3本を手描きすると、11本の安定したトラスになり、Lv1 で85点以上', () => {
  for (const order of [[0, 1, 2], [1, 0, 2], [1, 2, 0]]) {
    const d = emptyDesign(12), lines = [deckLine, zigzag, topLine];
    for (const i of order) stroke(d, trace(lines[i]), i === 0);
    assert.equal(d.members.length, 11, `順番 ${order}: ${d.members.length}本`);
    assert.equal(roadCoverage(d).length, 0);
    const s = runSim(d, missionVehicle(MISSIONS[0]), 1);
    assert.equal(s.outcome, 'success');
    assert.ok(evaluateSubmission(d, MISSIONS[0], s.outcome).total >= 85);
  }
});
test('手ぶれがあっても（±0.15 m）、描いた順番によらず安定したトラスになる', () => {
  for (let seed = 1; seed <= 60; seed++) for (const order of [[0, 1, 2], [1, 2, 0]]) {
    const d = emptyDesign(12), lines = [deckLine, zigzag, topLine];
    order.forEach((i, k) => stroke(d, trace(lines[i], 0.15, seed * 10 + k), i === 0));
    assert.ok(staticCheck(d, cond0, {}).ok && !roadCoverage(d).length, `seed ${seed} 順番 ${order}: ${d.members.length}本`);
  }
});
test('曲線は約2 mごとに等間隔。まっすぐな線は区切らず、10 mをこえるときだけ分ける', () => {
  const arch = Array.from({ length: 41 }, (_, i) => [i * 0.3, 3 * (1 - ((i * 0.3 - 6) / 6) ** 2)]);
  const a = emptyDesign(12); stroke(a, trace(arch), false);
  const lens = a.members.map(m => memberLength(a, m));
  assert.equal(lens.length, 7); assert.ok(Math.max(...lens) - Math.min(...lens) < 0.3, lens.join());
  // 細かくふるえた線でも、本数は増えない
  const a2 = emptyDesign(12); stroke(a2, arch.map(([x, y], i) => [x + 0.12 * Math.sin(i * 2), y + 0.12 * Math.cos(i * 2.6)]), false);
  assert.ok(a2.members.length >= 6 && a2.members.length <= 9, `${a2.members.length}本`);
  const b = emptyDesign(12); stroke(b, trace([[2, 4], [10, 4]]), false); assert.equal(b.members.length, 1);
  const c = emptyDesign(28); stroke(c, trace([[0, 0], [28, 0]]), true); assert.equal(c.members.length, 3);
  assert.ok(c.members.every(m => memberLength(c, m) <= 10));
});
test('部材の途中に触れると、その部材を分けてつなぐ。材料・道路の区別・長さの合計は変わらない', () => {
  const d = emptyDesign(12); stroke(d, trace(deckLine), true, 'steel');
  const before = designStats(d).cost;
  attachPoint(d, 3, 0);
  assert.equal(d.members.length, 3);
  assert.ok(d.members.every(m => m.road && m.mat === 'steel'));
  close(designStats(d).cost, before, 1e-9);
});
test('不安定な理由：支えのない点・先がぶらぶらの点・支点につながらない部分・四角形を見分ける', () => {
  const d = emptyDesign(12); stroke(d, trace(deckLine), true);
  const r = explainUnstable(d); assert.equal(r.kind, 'straight'); assert.equal(getNode(d, r.nodeId).x, 6);
  const e = presetDesign('warren', 12); const tip = addNode(e, 6, 6); addMember(e, e.members.find(m => !m.road).a, tip, 'wood');
  assert.equal(explainUnstable(e).kind, 'loose'); assert.equal(explainUnstable(e).nodeId, tip);
  const f = emptyDesign(12); addMember(f, addNode(f, 3, 3), addNode(f, 6, 3), 'wood');
  assert.equal(explainUnstable(f).kind, 'apart');
  assert.equal(explainUnstable(presetDesign('frame', 20)).kind, 'shape');
});

console.log('■ 引き継ぎコード');
const handSample = { park: { best: 95, stars: 3, crown: false }, farm: { best: 89, stars: 3, crown: false }, town: { best: 91, stars: 3, crown: true }, quarry: { best: 64, stars: 1, crown: false } };
test('点数・★・👑が、コードにして戻しても変わらない（全部満点・0点・1つだけでも）', () => {
  assert.deepEqual(readCode(makeCode(handSample)).progress, handSample);
  const full = Object.fromEntries(MISSIONS.map(m => [m.id, { best: 100, stars: 3, crown: true }]));
  assert.deepEqual(readCode(makeCode(full)).progress, full);
  for (const m of MISSIONS) for (const [best, stars] of [[0, 1], [64, 1], [65, 2], [84, 2], [85, 3], [100, 3]]) {
    const one = { [m.id]: { best, stars, crown: false } };
    assert.deepEqual(readCode(makeCode(one)).progress, one);
  }
  assert.equal(makeCode({}), null);
});
test('前に書き写したコードは、これからも読める（変わったら handoff.js の VERSION を見直す）', () => {
  assert.equal(makeCode(handSample), '5FTD-4JER-9YWJ-EMRR-T6K3');
});
test('小文字・全角・空白・区切りなし・O と 0、I と 1 のちがいは気にしない', () => {
  const code = makeCode(handSample);
  const wide = code.replace(/[0-9A-Z]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).replace(/-/g, 'ー');
  for (const s of [code.toLowerCase(), code.replace(/-/g, ''), ` ${code.replace(/-/g, ' ')} `, wide, code.replace(/0/g, 'O').replace(/1/g, 'l')]) {
    assert.ok(readCode(s).ok, s);
  }
});
test('1文字の書き間違い、となりどうしの入れかえ、文字数のまちがいを見つける', () => {
  const s = makeCode(handSample).replace(/-/g, ''), chars = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  for (let i = 0; i < CODE_LENGTH; i++) {
    for (const c of chars) if (c !== s[i]) assert.ok(!readCode(s.slice(0, i) + c + s.slice(i + 1)).ok, `${i}文字目 ${c}`);
    if (i && s[i] !== s[i - 1]) assert.ok(!readCode(s.slice(0, i - 1) + s[i] + s[i - 1] + s.slice(i + 1)).ok, `${i}文字目の入れかえ`);
  }
  assert.ok(readCode(s.slice(1)).msg.includes('19文字'));
  assert.ok(!readCode('').ok); assert.ok(!readCode('0'.repeat(20)).ok); assert.ok(!readCode('あいう').ok);
});

console.log(`\n${pass} 件成功` + (process.exitCode ? '（失敗あり）' : ''));
