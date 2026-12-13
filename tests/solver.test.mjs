// 計算ロジックの検証（node tests/solver.test.mjs で実行）
import assert from 'node:assert/strict';
import { analyze } from '../js/solver.js';
import { MATERIALS, VEHICLES, G } from '../js/data.js';
import { presetDesign, PRESETS, designStats, roadCoverage, emptyDesign, addNode, addMember } from '../js/model.js';
import { staticCheck, estimateLimit, Simulation, structureOf } from '../js/sim.js';
import { buildLoads } from '../js/loads.js';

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
  for (const mat of ['wood', 'glulam', 'steel', 'cfrp']) {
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

console.log(`\n${pass} 件成功` + (process.exitCode ? '（失敗あり）' : ''));
