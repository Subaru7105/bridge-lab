// 画面操作（UI）と各モジュールのつなぎ
import { MATERIALS, MATERIAL_KEYS, VEHICLES, SPANS, memberProps } from './data.js';
import {
  presetDesign, emptyDesign, cloneDesign, getNode, addNode, addMember, canAddMember, removeMember, removeNode,
  isValidPosition, designStats, roadCoverage, memberLength, PRESETS, MAX_MEMBER_LENGTH,
} from './model.js';
import { Simulation, staticCheck, estimateLimit, BREAK_LABEL } from './sim.js';
import { Renderer } from './render.js';

const $ = id => document.getElementById(id);
const canvas = $('bridgeCanvas');
const renderer = new Renderer(canvas);
const sim = new Simulation();

const SPEEDS = { 1: [2, 'ゆっくり'], 2: [4, 'ふつう'], 3: [7, 'はやい'], 4: [12, 'とてもはやい'] };
const STORE_KEY = 'bridge-lab-v2';

const state = {
  design: presetDesign('warren', 20, 'wood'),
  tool: 'free',
  mat: 'wood',
  road: true,
  snap: true,
  undo: [],
  redo: [],
  selection: null,
  hover: null,
  pending: null,
  drag: null,
  preview: null,
  check: null,
  cond: { rain: 0, wind: 0, windDir: 'right', speed: 4 },
  vehicle: VEHICLES[0],
  weightT: 1,
  buckling: true,
  scale: 50,
  showRatios: false,
  history: [],
  recorded: false,
  inspect: null,
  adv: false, // 詳細設定を開いているか
};

// ---------------- 保存・読み込み（この端末のブラウザ内だけ） ----------------
function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      design: state.design, mat: state.mat, history: state.history,
    }));
  } catch { /* 保存できない環境では何もしない */ }
}
function load() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data.design?.nodes && data.design?.members && SPANS.includes(data.design.span)) state.design = data.design;
    if (MATERIALS[data.mat]) state.mat = data.mat;
    if (Array.isArray(data.history)) state.history = data.history.slice(-20);
  } catch { /* 壊れたデータは無視 */ }
}

// ---------------- 初期化：UI部品の生成 ----------------
function buildUI() {
  $('matbar').innerHTML = '<span class="matlabel">描く材料</span>' + MATERIAL_KEYS.map(k => {
    const m = MATERIALS[k];
    return `<button class="matbtn" role="radio" data-mat="${k}"><span class="dot" style="background:${m.color}"></span>${m.name}</button>`;
  }).join('');
  $('vehicleSelect').innerHTML = VEHICLES.map((v, i) => `<option value="${i}">${v.name}（${v.t} t）</option>`).join('');
  $('presetSelect').innerHTML = '<option value="">サンプルを選ぶ…</option>' +
    PRESETS.map(p => `<option value="${p.id}">${p.name}</option>`).join('');
  $('spanSelect').innerHTML = SPANS.map(s => `<option value="${s}">谷の幅 ${s} m</option>`).join('');
}

// ---------------- 設計の変更 ----------------
function beginChange() {
  state.undo.push(cloneDesign(state.design));
  if (state.undo.length > 80) state.undo.shift();
  state.redo = [];
}
function designChanged() {
  if (sim.hasResult) sim.reset();
  state.design.modified = true;
  state.inspect = null;
  if (state.selection) {
    const ok = state.selection.type === 'node' ? getNode(state.design, state.selection.id) : state.design.members.find(m => m.id === state.selection.id);
    if (!ok) state.selection = null;
  }
  if (state.pending && !getNode(state.design, state.pending)) state.pending = null;
  refreshCheck();
  save();
  updateAll();
}
function setDesign(d) {
  sim.reset();
  state.design = d;
  state.selection = null; state.pending = null; state.inspect = null;
  $('spanSelect').value = d.span;
  renderer.fit(d.span);
  refreshCheck(); save(); updateAll();
}
function undo() {
  if (sim.active || !state.undo.length) return;
  state.redo.push(cloneDesign(state.design));
  state.design = state.undo.pop();
  $('spanSelect').value = state.design.span; renderer.fit(state.design.span);
  designChanged();
}
function redo() {
  if (sim.active || !state.redo.length) return;
  state.undo.push(cloneDesign(state.design));
  state.design = state.redo.pop();
  $('spanSelect').value = state.design.span; renderer.fit(state.design.span);
  designChanged();
}

/** 車なしの状態で安定性・道路のつながりを確認 */
function refreshCheck() {
  const d = state.design;
  const res = staticCheck(d, state.cond, { buckling: state.buckling });
  state.check = { res, gaps: roadCoverage(d) };
}

// ---------------- 座標・当たり判定 ----------------
function positions() {
  if (sim.hasResult) return sim.nodePositions(state.scale);
  return new Map(state.design.nodes.map(n => [n.id, [n.x, n.y]]));
}
function localPoint(e) {
  const r = canvas.getBoundingClientRect();
  return { px: e.clientX - r.left, py: e.clientY - r.top };
}
function snapPoint(w) {
  const g = state.snap ? 0.5 : 0.05;
  return { x: Math.round(w.x / g) * g, y: Math.round(w.y / g) * g };
}

// ---------------- 吸着（スナップ） ----------------
const FREE_SEG = 2.0; // 手描きの線を区切る長さ [m]
/**
 * 画面上の点の近くにある節点を探す（支点は広めに吸着する）。
 * exclude: 対象から外す節点ID
 */
function magnetNode(px, py, touch, pos = positions(), exclude = null) {
  const s = renderer.view.s;
  const rNode = touch ? 26 : 16;
  const rAnchor = Math.max(touch ? 34 : 26, 1.1 * s);
  let best = null, bestScore = 1;
  for (const n of state.design.nodes) {
    if (n.id === exclude) continue;
    const p = pos.get(n.id);
    const d = Math.hypot(renderer.sx(p[0]) - px, renderer.sy(p[1]) - py);
    const score = d / (n.anchor ? rAnchor : rNode);
    if (score < bestScore) { bestScore = score; best = n.id; }
  }
  return best;
}
function pointAt(px, py, touch, exclude) {
  const id = magnetNode(px, py, touch, positions(), exclude);
  if (id) { const n = getNode(state.design, id); return { id, x: n.x, y: n.y }; }
  const s = snapPoint(renderer.toWorld(px, py));
  return { id: null, x: s.x, y: s.y };
}

/**
 * 手描きの軌跡を、線に沿ってほぼ FREE_SEG ごとの「等間隔」の点列に区切る。
 * 全長から本数を決めて均等に割るので、最後の1本だけ短くなることもない。
 */
function planFreehand(path, startId, endId) {
  const d = state.design;
  const nearNode = (x, y) => d.nodes.find(n => Math.hypot(n.x - x, n.y - y) < (n.anchor ? 0.9 : 0.5));
  // 途中の点は細かい方眼（0.1 m）にだけ寄せる。粗く寄せると等間隔が崩れるため
  const tidy = v => (state.snap ? Math.round(v * 10) / 10 : v);
  // 始点・終点が節点に吸着していれば、その位置を軌跡の端にする
  const line = path.map(p => [p[0], p[1]]);
  if (startId) { const n = getNode(d, startId); line[0] = [n.x, n.y]; }
  if (endId) { const n = getNode(d, endId); line[line.length - 1] = [n.x, n.y]; }
  // 軌跡の長さ（累積）
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]));
  const total = cum[cum.length - 1];
  const at = len => {
    let i = 1;
    while (i < line.length - 1 && cum[i] < len) i++;
    const seg = cum[i] - cum[i - 1] || 1;
    const t = Math.min(1, Math.max(0, (len - cum[i - 1]) / seg));
    return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
  };
  const pts = [];
  const push = (x, y, id) => {
    if (!id) {
      const nn = nearNode(x, y);
      if (nn) { id = nn.id; x = nn.x; y = nn.y; }
      else {
        x = tidy(x); y = tidy(y);
        if (!isValidPosition(d, x, y)) return;
      }
    }
    const last = pts[pts.length - 1];
    if (last && (last.id && last.id === id || Math.hypot(last.x - x, last.y - y) < 0.3)) return;
    pts.push({ x, y, id: id || null });
  };
  push(line[0][0], line[0][1], startId);
  const n = Math.max(1, Math.round(total / FREE_SEG));
  for (let k = 1; k < n; k++) { const [x, y] = at(total * k / n); push(x, y, null); }
  const e = line[line.length - 1];
  push(e[0], e[1], endId);
  return pts;
}

/** 手描きの点列から節点と部材を作る（1回の「戻る」で取り消せる） */
function commitFreehand(pts) {
  if (pts.length < 2) { toast('線が短すぎます。もう少し長くなぞってください。'); return; }
  const d = state.design;
  const snapshot = cloneDesign(d);
  const ids = pts.map(p => p.id || addNode(d, p.x, p.y));
  let made = 0;
  for (let i = 0; i < ids.length - 1; i++) {
    if (canAddMember(d, ids[i], ids[i + 1]).ok) { addMember(d, ids[i], ids[i + 1], state.mat, state.road); made++; }
  }
  // 部材につながらなかった新しい節点は残さない
  const used = new Set(d.members.flatMap(m => [m.a, m.b]));
  d.nodes = d.nodes.filter(n => n.anchor || used.has(n.id) || snapshot.nodes.some(o => o.id === n.id));
  if (!made) { state.design = snapshot; toast('部材を作れませんでした（同じ線がすでにあるか、岩の中です）。'); return; }
  state.design = snapshot; beginChange(); state.design = d;
  designChanged();
  const toAnchor = pts.filter(p => p.id && getNode(d, p.id)?.anchor).length;
  toast(`部材を ${made} 本つくりました` + (toAnchor ? '（支点につながりました）' : ''));
}

// ---------------- ポインター操作（マウス・タッチ共通） ----------------
function onPointerDown(e) {
  if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
  const readOnly = state.tool === 'select' && sim.hasResult; // 結果を見ながら部材を選ぶだけなら結果を保つ
  if (!readOnly) {
    if (sim.active) { toast('試験中は編集できません。「↺ 設計にもどる」を押してください。'); return; }
    if (sim.hasResult) { sim.reset(); updateAll(); }
  }
  const { px, py } = localPoint(e);
  const touch = e.pointerType !== 'mouse';
  const pos = positions();
  const hit = renderer.hitTest(px, py, state.design, pos, touch);
  canvas.setPointerCapture?.(e.pointerId);

  if (state.tool === 'free' || state.tool === 'line') {
    const st = pointAt(px, py, touch);
    state.drag = { kind: state.tool, startNode: st.id, start: [st.x, st.y], path: [[st.x, st.y]], px, py, moved: false, touch, hit };
  } else if (state.tool === 'select') {
    state.selection = hit;
    if (!readOnly && hit?.type === 'node' && !getNode(state.design, hit.id).anchor) {
      state.drag = { kind: 'move', id: hit.id, px, py, moved: false };
    }
    updateSelectionPanel();
  } else if (state.tool === 'erase') {
    state.drag = { kind: 'erase', changed: false, touch };
    eraseAt(hit);
  }
  requestDraw();
}

function onPointerMove(e) {
  const { px, py } = localPoint(e);
  const touch = e.pointerType !== 'mouse';
  const dr = state.drag;
  if (!dr) {
    if (e.pointerType === 'mouse' && (!sim.active || state.tool === 'select')) {
      const drawing = state.tool === 'free' || state.tool === 'line';
      const h = drawing ? (() => { const id = magnetNode(px, py, false); return id ? { type: 'node', id } : null; })()
        : renderer.hitTest(px, py, state.design, positions(), false);
      if (JSON.stringify(h) !== JSON.stringify(state.hover)) { state.hover = h; requestDraw(); }
      canvas.style.cursor = drawing ? 'crosshair' : h ? 'pointer' : 'default';
    }
    return;
  }
  if (Math.hypot(px - dr.px, py - dr.py) > 6) {
    if (!dr.moved && (dr.kind === 'free' || dr.kind === 'line') && state.selection) { state.selection = null; updateSelectionPanel(); }
    dr.moved = true;
  }
  if (dr.kind === 'free' && dr.moved) {
    // マウスを速く動かすと位置の通知が粗くなるので、ブラウザがまとめた途中の位置も使う
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of (evs.length ? evs : [e])) {
      const lp2 = localPoint(ev);
      const w = renderer.toWorld(lp2.px, lp2.py);
      const lp = dr.path[dr.path.length - 1];
      if (Math.hypot(w.x - lp[0], w.y - lp[1]) > 0.05) dr.path.push([w.x, w.y]);
    }
    const endId = magnetNode(px, py, touch, positions(), dr.startNode);
    state.hover = endId ? { type: 'node', id: endId } : null;
    state.preview = { kind: 'free', path: dr.path, pts: planFreehand(dr.path, dr.startNode, endId), mat: state.mat, road: state.road };
    requestDraw();
  } else if (dr.kind === 'line' && dr.moved) {
    const ep = pointAt(px, py, touch, dr.startNode);
    state.hover = ep.id ? { type: 'node', id: ep.id } : null;
    const len = Math.hypot(ep.x - dr.start[0], ep.y - dr.start[1]);
    state.preview = { a: dr.start, b: [ep.x, ep.y], len, ok: len <= MAX_MEMBER_LENGTH && len >= 0.4, mat: state.mat, road: state.road };
    requestDraw();
  } else if (dr.kind === 'move' && dr.moved) {
    const n = getNode(state.design, dr.id);
    const s = snapPoint(renderer.toWorld(px, py));
    if ((s.x !== n.x || s.y !== n.y) && isValidPosition(state.design, s.x, s.y) && !state.design.nodes.some(o => o !== n && Math.hypot(o.x - s.x, o.y - s.y) < 0.2)) {
      if (!dr.began) { beginChange(); dr.began = true; }
      n.x = s.x; n.y = s.y;
      refreshCheck();
      updateSelectionPanel(); updateStats();
      requestDraw();
    }
  } else if (dr.kind === 'erase') {
    eraseAt(renderer.hitTest(px, py, state.design, positions(), touch));
  }
}

function onPointerUp(e) {
  const dr = state.drag;
  state.drag = null;
  state.preview = null;
  if (!dr) return;
  const { px, py } = localPoint(e);
  const touch = e.pointerType !== 'mouse';
  if ((dr.kind === 'free' || dr.kind === 'line') && dr.moved) {
    const ep = pointAt(px, py, touch, dr.startNode);
    if (dr.kind === 'free') {
      const w = renderer.toWorld(px, py);
      dr.path.push(ep.id ? [ep.x, ep.y] : [w.x, w.y]);
      commitFreehand(planFreehand(dr.path, dr.startNode, ep.id));
    } else {
      connect(dr.startNode, dr.start, ep.id, [ep.x, ep.y]);
    }
    state.pending = null;
    state.hover = null;
  } else if (dr.kind === 'free' || dr.kind === 'line') {
    // タップ（クリック）：節点を置く／選んでつなぐ
    const hitId = magnetNode(px, py, touch);
    const hit = hitId ? { type: 'node', id: hitId } : renderer.hitTest(px, py, state.design, positions(), touch);
    if (hit?.type === 'node') {
      if (state.pending === hit.id) state.pending = null;
      else if (state.pending) { if (connect(state.pending, null, hit.id, null)) state.pending = hit.id; }
      else state.pending = hit.id;
    } else if (hit?.type === 'member') {
      state.pending = null;
      state.selection = hit; updateSelectionPanel();
    } else {
      const s = snapPoint(renderer.toWorld(px, py));
      if (!isValidPosition(state.design, s.x, s.y)) { toast('そこには節点を置けません（岩や水の中です）。'); }
      else if (state.pending) {
        const before = state.design.nodes.length;
        if (connect(state.pending, null, null, [s.x, s.y])) state.pending = state.design.nodes.length > before ? state.design.nodes[state.design.nodes.length - 1].id : state.pending;
      } else {
        const near = state.design.nodes.find(o => Math.hypot(o.x - s.x, o.y - s.y) < 0.2);
        if (near) state.pending = near.id;
        else { beginChange(); state.pending = addNode(state.design, s.x, s.y); designChanged(); }
      }
    }
  } else if (dr.kind === 'move' && dr.began) {
    designChanged();
  } else if (dr.kind === 'erase') {
    if (dr.changed) designChanged();
    else if (!dr.touched) {
      // 何もない所をなぞった＝描こうとした可能性が高い
      toast('いまは「⌫ 消去」モードです。線を描くには手描きにもどってください。', { label: '✏️ 手描きにもどる', fn: () => setTool('free') });
    }
  }
  updateHint();
  requestDraw();
}

/** 2点を部材でつなぐ（必要なら節点を新しく作る）。成功で true */
function connect(aId, aPt, bId, bPt) {
  const d = state.design;
  const snapshot = cloneDesign(d);
  const ensure = (id, pt) => {
    if (id) return id;
    const near = d.nodes.find(o => Math.hypot(o.x - pt[0], o.y - pt[1]) < 0.2);
    if (near) return near.id;
    if (!isValidPosition(d, pt[0], pt[1])) return null;
    return addNode(d, pt[0], pt[1]);
  };
  const a = ensure(aId, aPt), b = ensure(bId, bPt);
  if (!a || !b) { state.design = snapshot; toast('そこには節点を置けません（岩や水の中です）。'); return false; }
  const chk = canAddMember(d, a, b);
  if (!chk.ok) { state.design = snapshot; toast(chk.msg); return false; }
  state.design = snapshot;
  beginChange();
  state.design = d;
  addMember(d, a, b, state.mat, state.road);
  designChanged();
  return true;
}

function eraseAt(hit) {
  if (!hit) return;
  if (state.drag) state.drag.touched = true;
  const d = state.design;
  if (hit.type === 'node') {
    const n = getNode(d, hit.id);
    if (n.anchor) { toast('支点（赤い丸）は消せません。支点の種類は「選択・移動」で変えられます。'); return; }
    if (!state.drag?.changed) beginChange();
    removeNode(d, hit.id);
  } else {
    if (!state.drag?.changed) beginChange();
    removeMember(d, hit.id);
  }
  if (state.drag) state.drag.changed = true;
  // 消去中も表示だけ更新（確定は指を離したとき）
  refreshCheck(); updateStats(); requestDraw();
}

function deleteSelection() {
  const s = state.selection;
  if (!s || sim.active) return;
  if (s.type === 'node') {
    if (getNode(state.design, s.id).anchor) { toast('支点は消せません。'); return; }
    beginChange(); removeNode(state.design, s.id);
  } else { beginChange(); removeMember(state.design, s.id); }
  state.selection = null;
  designChanged();
}

// ---------------- シミュレーション ----------------
function startOrPause() {
  if (sim.phase === 'running') { sim.pause(); updateAll(); return; }
  if (sim.phase === 'paused') { sim.resume(); updateAll(); return; }
  if (!state.design.members.length) { toast('まず部材を描いて橋を作りましょう。'); return; }
  state.pending = null; state.selection = null; state.recorded = false;
  sim.start(state.design, state.cond, state.vehicle, state.weightT, { buckling: state.buckling }, state.scale);
  updateAll();
}
function backToDesign() {
  sim.reset();
  updateAll();
}

function recordHistory() {
  if (state.recorded || sim.phase !== 'done') return;
  state.recorded = true;
  const st = designStats(state.design);
  state.history.push({
    name: state.design.name + (state.design.modified ? '（改）' : ''),
    vehicle: `${state.vehicle.name} ${state.weightT}t`,
    rain: state.cond.rain, wind: state.cond.wind,
    ratio: sim.maxRatio, mass: st.mass, cost: st.cost, outcome: sim.outcome,
  });
  if (state.history.length > 20) state.history.shift();
  save();
  renderHistory();
}

// ---------------- 表示の更新 ----------------
const OUTCOME = {
  success: ['渡りきった！', 'ok'],
  damaged: ['一部破損', 'ng'],
  collapsed: ['崩壊', 'ng'],
  fell: ['車が落下', 'ng'],
  unstable: ['不安定', 'un'],
};

function updateAll() {
  updateStats(); updateButtons(); updateResult(); updateSelectionPanel(); updateHint(); renderHistory(); renderInspect();
  requestDraw();
}

function updateStats() {
  const st = designStats(state.design);
  $('statMass').textContent = Math.round(st.mass).toLocaleString();
  $('statCost').textContent = st.cost.toFixed(1);
  $('statCount').textContent = st.count;
  const r = $('statRatio');
  if (sim.hasResult && (sim.current || sim.broken.size)) {
    const pct = sim.maxRatio * 100;
    r.textContent = pct >= 1000 ? '999+' : pct.toFixed(0);
    r.className = pct >= 100 ? 'bad' : pct >= 80 ? 'warn' : 'good';
    $('statDisp').textContent = (sim.maxDisp * 1000).toFixed(1);
  } else { r.textContent = '—'; r.className = ''; $('statDisp').textContent = '—'; }
}

function updateButtons() {
  const erasing = state.tool === 'erase' && !sim.active;
  $('eraseBar').hidden = !erasing;
  $('canvaswrap').classList.toggle('erasing', erasing);
  const b = $('startBtn');
  b.classList.toggle('pause', sim.phase === 'running');
  b.textContent = sim.phase === 'running' ? '⏸ 一時停止' : sim.phase === 'paused' ? '▶ 再開' : sim.phase === 'done' ? '▶ もう一度走らせる' : '▶ テスト走行';
  b.disabled = sim.phase === 'collapsing';
  $('resetBtn').style.display = sim.hasResult ? '' : 'none';
  $('vehicleSelect').disabled = sim.active;
  $('spanSelect').disabled = sim.active;
  $('presetSelect').disabled = sim.active;
  $('bucklingToggle').disabled = sim.active;
  const s = $('status');
  const map = {
    idle: ['設計モード', ''], running: ['試験中', 'running'], paused: ['一時停止中', 'warn'],
    collapsing: [sim.outcome === 'unstable' ? '構造が不安定' : sim.outcome === 'fell' ? '車が落下…' : '崩壊中…', 'bad'],
    done: ['試験完了', sim.outcome === 'success' ? 'running' : 'bad'],
  };
  const [txt, cls] = map[sim.phase];
  s.textContent = txt; s.className = 'status ' + cls;
  document.querySelectorAll('.tool').forEach(t => t.classList.toggle('active', t.dataset.tool === state.tool));
  document.querySelectorAll('.matbtn').forEach(t => { const on = t.dataset.mat === state.mat; t.classList.toggle('active', on); t.setAttribute('aria-checked', on); });
  $('undoBtn').disabled = !state.undo.length || sim.active;
  $('redoBtn').disabled = !state.redo.length || sim.active;
  const m = MATERIALS[state.mat];
  const st = n => '★'.repeat(n) + '☆'.repeat(5 - n);
  $('matinfo').innerHTML = `<span><span class="tag">${m.name}</span>${m.desc}</span>
    <span class="stars">強さ<b>${st(m.stars.strength)}</b>　軽さ<b>${st(m.stars.light)}</b>　安さ<b>${st(m.stars.cheap)}</b></span>
    <span class="spec">引張強さ ${(m.fa * m.A).toFixed(0)} kN ・ ${(m.density * m.A).toFixed(1)} kg/m ・ ${m.costPerM} 万円/m</span>`;
}

function memberLabel(id) {
  const m = state.design.members.find(x => x.id === id);
  if (!m) return '部材';
  const a = getNode(state.design, m.a), b = getNode(state.design, m.b);
  const ang = Math.abs(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI);
  const dir = m.road ? '道路面の部材' : ang < 15 || ang > 165 ? '横の部材' : ang > 75 && ang < 105 ? '縦の部材' : '斜めの部材';
  return `${MATERIALS[m.mat].name}の${dir}（${memberLength(state.design, m).toFixed(1)} m）`;
}

function updateResult() {
  const el = $('result');
  const ev = $('events');
  const short = $('resultShort');
  const set = (cls, html) => {
    el.className = 'result ' + cls; el.innerHTML = html;
    // キャンバス左下のモニターに見出しだけを出す
    const m = html.match(/<h3>([\s\S]*?)<\/h3>/);
    short.className = 'monitor-result ' + cls;
    short.textContent = m ? m[1].replace(/<[^>]+>/g, '') : '';
  };
  const carAt = x => x < 0 ? '橋に乗り始めた' : x > state.design.span ? '橋を渡り終える' : `${x.toFixed(1)} m 地点の`;
  const during = sim.events.filter(e => e.during).length;
  ev.innerHTML = sim.events.length ? '<ul>' + sim.events.filter(e => !e.during).map(e =>
    `<li>💥 車が${carAt(e.carX)}とき、${memberLabel(e.memberId)}が<b>${BREAK_LABEL[e.mode]}</b>（負荷率 ${(e.ratio * 100).toFixed(0)}%・力 ${Math.abs(e.N).toFixed(0)} kN）</li>`).join('')
    + (during ? `<li>…崩れる途中で、さらに ${during} 本の部材が大きく変形して壊れました。</li>` : '') + '</ul>' : '';

  if (sim.phase === 'idle') {
    const c = state.check;
    if (!state.design.members.length) return set('', '<h3>橋を作ってみよう</h3>✏️ 手描きで、左の赤い丸（支点）から右の赤い丸までなぞってみよう。上の「構造サンプル」から形を選ぶこともできます。');
    if (!c.res.ok) {
      return set('unstable', `<h3>⚠ 構造が不安定です</h3>この組み方では、力がかかると形を保てません（部材が壊れるのとは違います）。
        ${c.res.nodeId ? '<b>紫の点線の節点</b>のまわりが動いてしまいます。' : ''}
        <ul><li>四角形の中に斜めの部材を入れて、三角形を作りましょう。</li><li>すべての部材が、支点（赤い丸）までつながっているか確認しましょう。</li></ul>`);
    }
    const notes = [];
    if (c.gaps.length) notes.push(`道路面が <b>${c.gaps.map(g => `${g[0].toFixed(1)}〜${g[1].toFixed(1)} m`).join('、')}</b> の区間で途切れています。このままだと車が落ちます。`);
    if (c.res.isolated?.length) notes.push(`どの部材にもつながっていない節点が ${c.res.isolated.length} 個あります（オレンジの点線）。計算では無視されます。`);
    if (c.res.maxRatio >= 1) notes.push('車が乗る前から、橋自身の重さ・雨・風で強度を超える部材があります。');
    if (notes.length) return set('warn', '<h3>試験の前に確認しよう</h3><ul>' + notes.map(n => `<li>${n}</li>`).join('') + '</ul>');
    return set('', `<h3>準備OK</h3>「▶ テスト走行」で <b>${state.vehicle.name}（${state.weightT} t）</b> を走らせます。どの部材に力が集中するか観察しよう。
      <br><span class="muted">車なしの状態（自重・雨・風）での最大負荷率：${(c.res.maxRatio * 100).toFixed(1)}%</span>`);
  }
  if (sim.phase === 'running' || sim.phase === 'paused') {
    const cur = sim.current;
    const pos = sim.carX < 0 ? '左岸で待機中' : sim.carX > state.design.span ? '右岸に到着' : `橋の上 ${sim.carX.toFixed(1)} m 地点`;
    return set(sim.broken.size ? 'warn' : '', `<h3>${sim.phase === 'paused' ? '⏸ 一時停止中' : '🚗 試験中'}：${pos}</h3>
      いまの最大負荷率 <b>${cur ? (cur.maxRatio * 100).toFixed(1) : '—'}%</b> ／ いまの最大変形 <b>${cur ? (cur.maxDisp * 1000).toFixed(2) : '—'} mm</b>（表示は×${state.scale}）
      ${sim.broken.size ? `<br>⚠ すでに ${sim.broken.size} 本の部材が壊れています。` : ''}`);
  }
  // 結果
  const pct = (sim.maxRatio * 100).toFixed(1);
  const mm = (sim.maxDisp * 1000).toFixed(2);
  const first = sim.events[0];
  const modeAdvice = {
    buckle: '押される力で<b>座屈</b>しました。押される部材を短くする（途中に節点を入れて三角形で区切る）か、座屈に強い材料に替えてみよう。',
    crush: '押される力に材料が耐えられませんでした。部材を増やして力を分けるか、強い材料に替えてみよう。',
    tension: '引っぱる力で切れました。その部分を強い材料に替えるか、力が分かれるように部材を追加してみよう。',
  };
  switch (sim.outcome) {
    case 'unstable':
      return set('unstable', `<h3>⚠ 構造が不安定です</h3>部材が壊れたのではなく、<b>組み方そのものが形を保てない</b>ため、橋が崩れました。
        <ul><li>四角形には斜めの部材を入れて三角形にしましょう。</li><li>部材が支点（赤い丸）までつながっているか確認しましょう。</li></ul>`);
    case 'fell':
      return set('bad', `<h3>🌊 車が落ちてしまった</h3>${sim.broken.size ? '道路面の部材が壊れて、' : '道路面が途切れていて、'}車が通れませんでした。
        <ul><li>「道路面として描く」をオンにして、左右の崖の間を道路でつなぎましょう。</li></ul>`);
    case 'collapsed':
      return set('bad', `<h3>💥 橋が崩れた！</h3>部材が次々に壊れ、橋が形を保てなくなりました（壊れた部材 ${sim.broken.size} 本）。
        <ul>${first ? `<li>最初に壊れたのは ${memberLabel(first.memberId)}。${modeAdvice[first.mode]}</li>` : ''}
        <li>車を軽くする、材料を替える、三角形を増やすなどして、もう一度試してみよう。</li></ul>`);
    case 'damaged':
      return set('warn', `<h3>⚠ 渡れたけれど、部材が ${sim.broken.size} 本壊れた</h3>ほかの部材が力を受け持って崩壊はしませんでした（最大負荷率 ${pct}%、最大変形 ${mm} mm）。
        <ul>${first ? `<li>${modeAdvice[first.mode]}</li>` : ''}</ul>`);
    case 'success': {
      const r = sim.maxRatio;
      const advice = r < 0.5
        ? 'まだ余裕があります。部材を減らしたり安い材料に替えたりして、<b>コストを下げても渡れるか</b>挑戦してみよう。車を重くするのもよい。'
        : r < 0.8 ? 'ほどよい余裕です。黄色の部材が力を多く受け持っています。'
          : 'ぎりぎりでした。オレンジの部材に力が集中しています。そこを補強すると安心です。';
      return set('good', `<h3>🎉 渡りきった！</h3>最大負荷率 <b>${pct}%</b>、最大変形 <b>${mm} mm</b>（計算値）。<ul><li>${advice}</li></ul>
        <span class="muted">色は、車が走った間に各部材が受けた一番大きな負荷を示しています。</span>`);
    }
  }
}

function updateSelectionPanel() {
  const el = $('selection');
  const s = state.selection;
  const d = state.design;
  $('selCard').hidden = !s;
  if (!s) { el.innerHTML = ''; return; }
  if (s.type === 'member') {
    const m = d.members.find(x => x.id === s.id);
    if (!m) { state.selection = null; return updateSelectionPanel(); }
    const L = memberLength(d, m);
    const p = memberProps(m.mat, L);
    const capC = state.buckling ? Math.min(p.capCrush, p.capBuckle) : p.capCrush;
    let res = '';
    const cur = sim.current?.members.get(m.id);
    const env = sim.envelope.get(m.id);
    const brk = sim.broken.get(m.id);
    if (brk) res = `<dt>状態</dt><dd style="color:#b91c1c">${BREAK_LABEL[brk.mode]}</dd>`;
    else if (cur) res = `<dt>いまの力</dt><dd>${Math.abs(cur.N).toFixed(1)} kN（${cur.N >= 0 ? '引っぱり' : '押し'}）</dd><dt>いまの負荷率</dt><dd>${(cur.ratio * 100).toFixed(1)}%</dd>`;
    if (env !== undefined && !brk) res += `<dt>試験中の最大</dt><dd>${(env * 100).toFixed(1)}%</dd>`;
    el.innerHTML = `<dl>
      <dt>部材</dt><dd>${memberLabel(m.id)}</dd>
      <dt>重さ</dt><dd>${p.mass.toFixed(1)} kg</dd>
      <dt>コスト</dt><dd>${p.cost.toFixed(1)} 万円</dd>
      <dt>引っぱりに耐える力</dt><dd>${p.capTension.toFixed(0)} kN</dd>
      <dt>押しに耐える力</dt><dd>${capC.toFixed(0)} kN${state.buckling && p.capBuckle < p.capCrush ? '（座屈で決まる）' : ''}</dd>
      ${res}</dl>
      <div class="row"><select id="selMat" ${sim.active ? 'disabled' : ''}>${MATERIAL_KEYS.map(k => `<option value="${k}" ${k === m.mat ? 'selected' : ''}>${MATERIALS[k].name}</option>`).join('')}</select>
      <label class="check"><input type="checkbox" id="selRoad" ${m.road ? 'checked' : ''} ${sim.active ? 'disabled' : ''}> 道路面</label></div>
      <div class="row"><button id="selAll" ${sim.active ? 'disabled' : ''}>全部材をこの材料に</button></div>`;
    el.insertAdjacentHTML('afterbegin', `<div class="row quick"><button id="selDel" class="danger" ${sim.active ? 'disabled' : ''}>🗑 この部材を消す</button></div>`);
    $('selMat').onchange = e => { beginChange(); m.mat = e.target.value; state.mat = m.mat; designChanged(); };
    $('selRoad').onchange = e => { beginChange(); m.road = e.target.checked; designChanged(); };
    $('selAll').onclick = () => { beginChange(); d.members.forEach(x => { x.mat = m.mat; }); designChanged(); toast(`すべての部材を${MATERIALS[m.mat].name}にしました。`); };
    $('selDel').onclick = deleteSelection;
  } else {
    const n = getNode(d, s.id);
    if (!n) { state.selection = null; return updateSelectionPanel(); }
    const deg = d.members.filter(m => m.a === n.id || m.b === n.id).length;
    const u = sim.current?.disp.get(n.id);
    el.innerHTML = `<dl>
      <dt>節点</dt><dd>${n.anchor ? '支点（崖に固定）' : 'ふつうの節点'}</dd>
      <dt>位置</dt><dd>x = ${n.x.toFixed(2)} m, y = ${n.y.toFixed(2)} m</dd>
      <dt>つながる部材</dt><dd>${deg} 本</dd>
      ${u ? `<dt>変形（計算値）</dt><dd>${(Math.hypot(u[0], u[1]) * 1000).toFixed(2)} mm</dd>` : ''}
      </dl>
      ${n.anchor ? `<div class="field"><label for="selSupport">支点の種類</label><select id="selSupport" ${sim.active ? 'disabled' : ''}>
          <option value="pin" ${n.support === 'pin' ? 'selected' : ''}>ピン支持（縦・横とも固定）</option>
          <option value="roller" ${n.support === 'roller' ? 'selected' : ''}>ローラー支持（縦だけ固定・横に動ける）</option>
          <option value="" ${!n.support ? 'selected' : ''}>固定しない</option></select></div>`
        : `<p class="muted">「↖ 選択・移動」でドラッグすると位置を動かせます。</p>`}`;
    if (!n.anchor) el.insertAdjacentHTML('afterbegin', `<div class="row quick"><button id="selDel" class="danger" ${sim.active ? 'disabled' : ''}>🗑 この節点を消す（つながる部材も消えます）</button></div>`);
    if (n.anchor) $('selSupport').onchange = e => { beginChange(); n.support = e.target.value || null; designChanged(); };
    else $('selDel').onclick = deleteSelection;
  }
}

function updateHint() {
  const h = $('canvasHint');
  if (sim.hasResult) { h.textContent = ''; return; }
  const t = {
    free: '💡 ヒント：左の赤い丸（支点）から右の赤い丸まで、線をなぞって橋を描こう！「三角形」や「アーチ」にすると強くなるぞ！　まちがえた線はタップすると消せます。',
    line: state.pending ? '続けてクリックすると線がつながります。同じ点をもう一度クリック（または Esc）で終わり。' : 'ドラッグでまっすぐな部材を1本引きます。点や赤い丸の近くで離すと、自動でつながります。線をタップすると消したり材料を変えたりできます。',
    select: '節点をドラッグして形を変えられます。部材をクリックすると材料を変えたり、力の大きさを見たりできます。',
    erase: 'クリック（またはなぞる）と部材や節点を消せます。',
  };
  h.textContent = t[state.tool];
}

function renderHistory() {
  const tb = $('history').querySelector('tbody');
  if (!state.history.length) { tb.innerHTML = '<tr class="empty"><td colspan="7">試験をすると、ここに結果が残ります。改善前と改善後をくらべよう。</td></tr>'; return; }
  tb.innerHTML = state.history.map((h, i) => {
    const [label, cls] = OUTCOME[h.outcome] || ['—', ''];
    return `<tr><td>${i + 1}</td><td title="${h.name}">${h.name.length > 9 ? h.name.slice(0, 9) + '…' : h.name}</td><td>${h.vehicle}${h.rain ? ' 雨' : ''}${h.wind ? ' 風' : ''}</td>
      <td>${h.outcome === 'unstable' ? '—' : (h.ratio * 100).toFixed(0) + '%'}</td><td>${Math.round(h.mass)}kg</td><td>${h.cost.toFixed(1)}万</td><td class="${cls}">${label}</td></tr>`;
  }).reverse().join('');
}

function renderInspect() {
  const el = $('inspectOut');
  const r = state.inspect;
  if (!r) { el.innerHTML = ''; return; }
  if (!r.ok) { el.innerHTML = r.reason === 'gap' ? '道路面が途切れているため調べられません。' : '構造が不安定なため調べられません。'; return; }
  const st = designStats(state.design);
  const t = r.limitT;
  el.innerHTML = t <= 0
    ? '車がなくても（自重・雨・風だけで）強度を超える部材があります。'
    : `<b>${state.vehicle.name}</b>の形の車なら、およそ <span class="big">${t >= 200 ? '200 t 以上' : t.toFixed(1) + ' t'}</span> まで<br>
      （最初に限界に達するのは${memberLabel(r.memberId)}、車が ${Math.max(0, r.carX).toFixed(1)} m 付近のとき）<br>
      コスト1万円あたり <b>${(t / Math.max(st.cost, 0.1)).toFixed(2)} t</b>・重さ100kgあたり <b>${(t / Math.max(st.mass / 100, 0.01)).toFixed(2)} t</b>
      <br><span class="muted">※最初の1本が限界に達する重さの目安です。いまの雨・風の条件を含みます。</span>`;
}

// ---------------- 描画ループ ----------------
let needDraw = true, last = 0;
function requestDraw() { needDraw = true; }
function frame(t) {
  const dt = last ? Math.min((t - last) / 1000, 0.05) : 0;
  last = t;
  const prevPhase = sim.phase, prevBroken = sim.broken.size;
  if (sim.phase === 'running' || sim.phase === 'collapsing') {
    sim.step(dt);
    needDraw = true;
    if (sim.phase !== prevPhase || sim.broken.size !== prevBroken) updateAll();
    else { updateStats(); if (Math.floor(t / 150) !== Math.floor((t - dt * 1000) / 150)) { updateResult(); if (state.selection) updateSelectionPanel(); } }
    if (sim.phase === 'done') recordHistory();
  }
  const weather = state.cond.rain > 0 || state.cond.wind > 0;
  if (needDraw || weather || sim.phase === 'paused') {
    drawScene(dt);
    needDraw = false;
  }
  requestAnimationFrame(frame);
}

function drawScene(dt) {
  const pos = positions();
  const resultMode = sim.hasResult;
  let ratios = null;
  if (resultMode) {
    ratios = (sim.phase === 'running' || sim.phase === 'paused') && sim.current
      ? new Map([...sim.current.members].map(([id, r]) => [id, r.ratio]))
      : sim.envelope;
  }
  let car = null;
  if (resultMode && sim.carX !== null) car = { pose: sim.carPose(pos), vehicle: state.vehicle, weightT: state.weightT };
  renderer.draw({
    design: state.design, pos, mode: resultMode ? 'result' : 'edit', ratios, eraseMode: state.tool === 'erase' && !resultMode,
    broken: resultMode ? sim.broken : null,
    selection: state.selection, hover: state.hover, pending: state.pending, preview: state.preview,
    car, cond: state.cond, dt, animateWeather: true,
    unstableNode: resultMode ? (sim.outcome === 'unstable' ? sim.unstableNode : null) : (state.check?.res.ok ? null : state.check?.res.nodeId),
    isolated: !resultMode ? state.check?.res.isolated : null,
    showRatios: state.showRatios,
    scaleLabel: resultMode && !sim.particles ? `変形の表示：×${state.scale}（実際の変形は数値を参照）` : '',
  });
}

/**
 * 画面上部に短いお知らせを出す。action（{label, fn}）を渡すとボタン付きになり、少し長く表示する。
 */
function toast(msg, action) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('actionable', !!action);
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { t.classList.remove('show'); action.fn(); };
    t.append(' ', b);
  }
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), action ? 5000 : 2600);
}

// ---------------- 詳細設定（しまってあるボタンの表示・非表示） ----------------
const ADV_KEY = 'bridge-lab-adv';
const ADV_TOOLS = ['line', 'select'];
function setAdvanced(on) {
  state.adv = on;
  document.body.classList.toggle('show-adv', on);
  const b = $('advBtn');
  b.setAttribute('aria-expanded', on);
  b.textContent = on ? '⚙ 詳細設定 ▲' : '⚙ 詳細設定 ▼';
  try { localStorage.setItem(ADV_KEY, on ? '1' : '0'); } catch { /* 保存できなくても動く */ }
  // しまったツールを選んだままにしない
  if (!on && ADV_TOOLS.includes(state.tool)) setTool('free');
}

function setTool(tool) {
  // キーボードで直線・選択を選んだときは、ボタンが見えるように詳細設定を開く
  if (ADV_TOOLS.includes(tool) && !state.adv) setAdvanced(true);
  state.tool = tool; state.pending = null; state.hover = null;
  updateButtons(); updateHint(); requestDraw();
}

// ---------------- イベント登録 ----------------
function bind() {
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', () => { state.drag = null; state.preview = null; requestDraw(); });
  canvas.addEventListener('pointerleave', () => { if (state.hover) { state.hover = null; requestDraw(); } });
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  document.querySelectorAll('.tool').forEach(b => b.addEventListener('click', () => {
    setTool(b.dataset.tool);
  }));
  $('matbar').addEventListener('click', e => {
    const b = e.target.closest('.matbtn'); if (!b) return;
    state.mat = b.dataset.mat;
    const s = state.selection;
    const name = MATERIALS[state.mat].name;
    if (s?.type === 'member' && !sim.active) {
      const m = state.design.members.find(x => x.id === s.id);
      if (m && m.mat !== state.mat) { beginChange(); m.mat = state.mat; designChanged(); toast(`選択中の部材を${name}にしました。`); }
    } else if (!sim.active && state.design.members.some(m => m.mat !== state.mat)) {
      // 材料ボタンは「これから描く部材」の材料。今ある橋は変わらないことを伝え、まとめて変える手段を出す
      toast(`これから描く部材を${name}にします（今ある橋はそのまま）。`, {
        label: `今ある部材もすべて${name}にする`,
        fn: () => { beginChange(); state.design.members.forEach(m => { m.mat = state.mat; }); designChanged(); toast(`すべての部材を${name}にしました。`); },
      });
    }
    save(); updateButtons();
  });
  $('advBtn').addEventListener('click', () => setAdvanced(!state.adv));
  $('roadToggle').addEventListener('change', e => { state.road = e.target.checked; });
  $('snapToggle').addEventListener('change', e => { state.snap = e.target.checked; });
  $('undoBtn').addEventListener('click', undo);
  $('redoBtn').addEventListener('click', redo);
  $('clearBtn').addEventListener('click', () => {
    if (sim.active) return;
    if (state.design.members.length && !confirm('部材と節点をすべて消しますか？（「戻る」で元に戻せます）')) return;
    beginChange();
    const d = emptyDesign(state.design.span); d.seq = state.design.seq;
    state.design = d; state.selection = null; state.pending = null;
    designChanged();
  });
  $('presetSelect').addEventListener('change', e => {
    const id = e.target.value; e.target.value = '';
    if (!id) return;
    if (state.design.members.length && state.design.modified && !confirm('いまの設計を置きかえますか？（「戻る」で元に戻せます）')) return;
    beginChange();
    setDesign(presetDesign(id, state.design.span, state.mat));
    const p = PRESETS.find(x => x.id === id);
    if (p?.note) toast(`${p.name}：${p.note}`);
  });
  $('spanSelect').addEventListener('change', e => {
    const span = +e.target.value;
    if (state.design.members.length && !confirm(`谷の幅を ${span} m に変えると、橋は標準の形（ワーレントラス）に作り直されます。よいですか？`)) { e.target.value = state.design.span; return; }
    beginChange();
    setDesign(presetDesign('warren', span, state.mat));
  });

  $('vehicleSelect').addEventListener('change', e => {
    state.vehicle = VEHICLES[+e.target.value];
    state.weightT = state.vehicle.t; $('weight').value = state.weightT;
    $('weightOut').textContent = `${state.weightT} t`;
    state.inspect = null; updateAll();
  });
  $('weight').addEventListener('input', e => {
    state.weightT = +e.target.value; $('weightOut').textContent = `${state.weightT} t`;
    if (sim.active) sim.weightT = state.weightT;
    state.inspect = null; updateResult(); renderInspect(); requestDraw();
  });
  const condInput = (id, key, fmt) => $(id).addEventListener('input', e => {
    state.cond[key] = +e.target.value; $(id + 'Out').textContent = fmt(state.cond[key]);
    if (!sim.hasResult) refreshCheck();
    state.inspect = null; updateResult(); renderInspect(); requestDraw();
  });
  condInput('rain', 'rain', v => `${v.toFixed(1)} kN/m`);
  condInput('wind', 'wind', v => `${v} kN`);
  document.querySelectorAll('.windDir').forEach(b => b.addEventListener('click', () => {
    state.cond.windDir = b.dataset.dir;
    document.querySelectorAll('.windDir').forEach(x => x.classList.toggle('active', x === b));
    if (!sim.hasResult) refreshCheck();
    state.inspect = null; updateResult(); renderInspect(); requestDraw();
  }));
  $('speed').addEventListener('input', e => {
    const [v, label] = SPEEDS[e.target.value]; state.cond.speed = v; $('speedOut').textContent = label;
  });
  $('bucklingToggle').addEventListener('change', e => {
    state.buckling = e.target.checked; refreshCheck(); state.inspect = null; updateAll();
  });
  $('scaleSelect').addEventListener('change', e => {
    state.scale = +e.target.value;
    if (sim.hasResult) sim.displayScale = state.scale;
    requestDraw(); updateResult();
  });
  $('ratioToggle').addEventListener('change', e => { state.showRatios = e.target.checked; requestDraw(); });
  $('inspectBtn').addEventListener('click', () => {
    state.inspect = estimateLimit(state.design, state.cond, state.vehicle, { buckling: state.buckling });
    if (state.inspect.ok && state.inspect.memberId) state.selection = { type: 'member', id: state.inspect.memberId };
    updateSelectionPanel(); renderInspect(); requestDraw();
  });
  $('eraseExit').addEventListener('click', () => setTool('free'));
  $('selClose').addEventListener('click', () => { state.selection = null; updateSelectionPanel(); requestDraw(); });
  $('clearHistory').addEventListener('click', () => { state.history = []; save(); renderHistory(); });
  $('startBtn').addEventListener('click', startOrPause);
  $('resetBtn').addEventListener('click', backToDesign);

  window.addEventListener('keydown', e => {
    if (e.target.closest('input, select, textarea')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); }
    else if (k === 'escape') { state.pending = null; state.selection = null; state.drag = null; state.preview = null; updateSelectionPanel(); updateHint(); requestDraw(); }
    else if (k === 'delete' || k === 'backspace') { if (state.selection) { e.preventDefault(); deleteSelection(); } }
    else if (k === 'f' || k === 'l' || k === 's' || k === 'e') setTool({ f: 'free', l: 'line', s: 'select', e: 'erase' }[k]);
    else if (k === ' ') { e.preventDefault(); startOrPause(); }
  });

  const ro = new ResizeObserver(() => { renderer.resize(state.design.span); requestDraw(); });
  ro.observe($('canvaswrap'));
}

// ---------------- 起動 ----------------
load();
buildUI();
$('spanSelect').value = state.design.span;
bind();
{ let open = false; try { open = localStorage.getItem(ADV_KEY) === '1'; } catch { /* 読めなければ閉じたまま */ } setAdvanced(open); }
renderer.resize(state.design.span);
refreshCheck();
updateAll();
requestAnimationFrame(frame);
