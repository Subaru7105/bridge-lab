// Canvas 描画（計算結果を受け取って描くだけ。計算はしない）
import { MATERIALS, terrain } from './data.js';
import { getNode } from './model.js';

// 古いブラウザ（iOS 15 以前の Safari など）向け：roundRect がなければ代わりを用意する
if (typeof CanvasRenderingContext2D !== 'undefined' && !CanvasRenderingContext2D.prototype.roundRect) {
  CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r = 0) {
    const rr = Math.max(0, Math.min(typeof r === 'number' ? r : 0, Math.abs(w) / 2, Math.abs(h) / 2));
    this.moveTo(x + rr, y);
    this.arcTo(x + w, y, x + w, y + h, rr);
    this.arcTo(x + w, y + h, x, y + h, rr);
    this.arcTo(x, y + h, x, y, rr);
    this.arcTo(x, y, x + w, y, rr);
    this.closePath();
  };
}

/** 動きを減らす設定（OSの「視差効果を減らす」など）が有効か */
const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export const RATIO_COLORS = [
  { max: 0.5, color: '#16a34a', label: '余裕あり' },
  { max: 0.8, color: '#eab308', label: '注意' },
  { max: 1.0, color: '#f97316', label: '高負荷' },
  { max: Infinity, color: '#dc2626', label: '強度超過' },
];
export function ratioColor(r) { return RATIO_COLORS.find(c => r < c.max).color; }

/** 引っぱり・押しの色。赤は「超過・破断」に使っているので避け、色の見え方のちがいに強い青とオレンジにする */
export const FORCE_COLORS = { tension: '#2563eb', compress: '#ea580c', none: '#94a3b8' };
/** 力の向きの色。負荷率2%未満は「ほとんど力なし」とする */
export function forceColor(N, ratio) { return ratio < 0.02 ? FORCE_COLORS.none : N > 0 ? FORCE_COLORS.tension : FORCE_COLORS.compress; }

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.W = 800; this.H = 500; this.dpr = 1;
    this.view = { s: 20, ox: 0, oy: 0 };
    this.rain = [];
    this.wind = [];
    this.t = 0;
  }

  resize(span) {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.W = r.width; this.H = r.height;
    this.fit(span);
  }

  fit(span) {
    const xmin = -4.5, xmax = span + 4.5, ymin = -8.2, ymax = 8.5;
    const s = Math.min(this.W / (xmax - xmin), this.H / (ymax - ymin));
    this.view.s = s;
    this.view.ox = (this.W - (xmax - xmin) * s) / 2 - xmin * s;
    this.view.oy = (this.H - (ymax - ymin) * s) / 2 + ymax * s;
  }

  sx(x) { return this.view.ox + x * this.view.s; }
  sy(y) { return this.view.oy - y * this.view.s; }
  toWorld(px, py) { return { x: (px - this.view.ox) / this.view.s, y: (this.view.oy - py) / this.view.s }; }

  /**
   * s: 描画状態
   * { design, pos(Map), mode:'edit'|'result', ratios(Map), broken(Map), selection, hover, pending,
   *   preview:{a:[x,y], b:[x,y], ok, len}, forces(Map 部材ID→力。渡すと引っぱり・押しで色分けする), car:{pose, vehicle, weightT}, cond, unstableNode, scaleLabel, dt, highlight }
   */
  draw(s) {
    const { ctx } = this;
    const d = s.design;
    if (!reduceMotion) this.t += s.dt || 0; // 動きを減らす設定では水面などを止める
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawBackground(d.span);
    this.drawMembers(s);
    this.drawNodes(s);
    if (s.car) this.drawCar(s.car);
    if (s.preview) this.drawPreview(s.preview);
    this.drawWeather(s.cond, s.dt || 0, s.animateWeather && !reduceMotion);
    this.drawOverlay(s);
  }

  drawBackground(span) {
    const { ctx, W, H } = this;
    const tr = terrain(span);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#dbeafe'); g.addColorStop(1, '#f8fbff');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // グリッド（1 m）
    const x0 = Math.floor(this.toWorld(0, 0).x), x1 = Math.ceil(this.toWorld(W, 0).x);
    const yTop = Math.ceil(this.toWorld(0, 0).y), yBot = Math.floor(this.toWorld(0, H).y);
    ctx.lineWidth = 1;
    for (let x = x0; x <= x1; x++) {
      ctx.strokeStyle = x % 5 === 0 ? 'rgba(100,116,139,.22)' : 'rgba(100,116,139,.09)';
      ctx.beginPath(); ctx.moveTo(this.sx(x), 0); ctx.lineTo(this.sx(x), H); ctx.stroke();
    }
    for (let y = yBot; y <= yTop; y++) {
      ctx.strokeStyle = y % 5 === 0 ? 'rgba(100,116,139,.22)' : 'rgba(100,116,139,.09)';
      ctx.beginPath(); ctx.moveTo(0, this.sy(y)); ctx.lineTo(W, this.sy(y)); ctx.stroke();
    }
    // 水
    const wy = this.sy(tr.waterY);
    const wg = ctx.createLinearGradient(0, wy, 0, H);
    wg.addColorStop(0, '#38bdf8'); wg.addColorStop(1, '#0369a1');
    ctx.fillStyle = wg;
    ctx.beginPath(); ctx.moveTo(0, H);
    for (let px = 0; px <= W; px += 8) ctx.lineTo(px, wy + Math.sin(px / 22 + this.t * 2) * 2.2);
    ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
    // 崖
    const rock = (pts) => {
      ctx.beginPath();
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(this.sx(x), this.sy(y)) : ctx.moveTo(this.sx(x), this.sy(y))));
      ctx.closePath(); ctx.fill();
    };
    ctx.fillStyle = '#64748b';
    const far = 60, bot = tr.bottomY - 10;
    rock([[-far, 0], [0, 0], [tr.leftFaceX(bot), bot], [-far, bot]]);
    rock([[span, 0], [far + span, 0], [far + span, bot], [tr.rightFaceX(bot), bot]]);
    ctx.fillStyle = 'rgba(15,23,42,.12)';
    rock([[-far, -0.5], [tr.leftFaceX(-0.5), -0.5], [tr.leftFaceX(bot), bot], [-far, bot]]);
    rock([[tr.rightFaceX(-0.5), -0.5], [far + span, -0.5], [far + span, bot], [tr.rightFaceX(bot), bot]]);
    // 両岸の道路
    for (const [a, b] of [[-far, 0], [span, span + far]]) {
      ctx.strokeStyle = '#334155'; ctx.lineWidth = Math.max(5, this.view.s * 0.32);
      ctx.beginPath(); ctx.moveTo(this.sx(a), this.sy(0) + ctx.lineWidth / 2); ctx.lineTo(this.sx(b), this.sy(0) + ctx.lineWidth / 2); ctx.stroke();
      ctx.strokeStyle = '#22c55e'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(this.sx(a), this.sy(0)); ctx.lineTo(this.sx(b), this.sy(0)); ctx.stroke();
    }
    // ゴール旗
    const gx = this.sx(span + 2.6), gy = this.sy(0);
    ctx.strokeStyle = '#1e293b'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(gx, gy); ctx.lineTo(gx, gy - this.view.s * 2.4); ctx.stroke();
    ctx.fillStyle = '#ef4444';
    ctx.beginPath(); ctx.moveTo(gx, gy - this.view.s * 2.4); ctx.lineTo(gx + this.view.s * 1.2, gy - this.view.s * 2.05); ctx.lineTo(gx, gy - this.view.s * 1.7); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#1e293b'; ctx.font = '700 12px system-ui,sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('GOAL', gx + 4, gy - this.view.s * 2.4 - 6);
    // 支間の寸法
    const dy = this.sy(tr.waterY) + 18;
    if (dy < this.H - 4) {
      ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.fillStyle = 'rgba(255,255,255,.95)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(this.sx(0), dy); ctx.lineTo(this.sx(span), dy); ctx.stroke();
      ctx.font = '600 11px system-ui,sans-serif'; ctx.textAlign = 'center';
      ctx.fillText(`谷の幅（支間）${span} m`, this.sx(span / 2), dy - 4);
    }
  }

  memberWidth(m) {
    const base = Math.max(3, Math.min(7, this.view.s * 0.16));
    return m.road ? base * 1.15 : base;
  }

  drawMembers(s) {
    const { ctx } = this;
    const d = s.design;
    // 道路面（アスファルト）
    for (const m of d.members) {
      if (!m.road || s.broken?.has(m.id)) continue;
      const a = s.pos.get(m.a), b = s.pos.get(m.b);
      ctx.strokeStyle = '#334155'; ctx.lineCap = 'round';
      ctx.lineWidth = this.memberWidth(m) + 6;
      ctx.beginPath(); ctx.moveTo(this.sx(a[0]), this.sy(a[1])); ctx.lineTo(this.sx(b[0]), this.sy(b[1])); ctx.stroke();
    }
    for (const m of d.members) {
      const a = s.pos.get(m.a), b = s.pos.get(m.b);
      const ax = this.sx(a[0]), ay = this.sy(a[1]), bx = this.sx(b[0]), by = this.sy(b[1]);
      let w = this.memberWidth(m);
      const brk = s.broken?.get(m.id);
      if (brk) {
        // 折れた部材：両端から短い破片を描く
        ctx.strokeStyle = '#dc2626'; ctx.lineWidth = w; ctx.lineCap = 'round';
        const f = 0.28;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + (bx - ax) * f, ay + (by - ay) * f + 6); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(bx + (ax - bx) * f, by + (ay - by) * f + 6); ctx.stroke();
        this.badge((ax + bx) / 2, (ay + by) / 2 + 4, '✕', '#dc2626');
        continue;
      }
      let color = MATERIALS[m.mat].color;
      const ratio = s.ratios?.get(m.id);
      if (s.mode === 'result' && ratio !== undefined) {
        color = ratioColor(ratio);
        // 引っぱり・押しで色分けするときは、力の余裕のなさを太さで表す
        if (s.forces?.has(m.id)) { color = forceColor(s.forces.get(m.id), ratio); w *= 0.8 + Math.min(1, ratio); }
      }
      const sel = s.selection?.type === 'member' && s.selection.id === m.id;
      const hov = s.hover?.type === 'member' && s.hover.id === m.id;
      if (sel || hov) {
        ctx.strokeStyle = s.eraseMode && hov ? 'rgba(220,38,38,.5)' : sel ? 'rgba(37,99,235,.45)' : 'rgba(37,99,235,.22)';
        ctx.lineWidth = w + 8; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      }
      ctx.strokeStyle = color; ctx.lineWidth = w; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      if (m.road) {
        ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 1.5; ctx.setLineDash([6, 5]); ctx.lineCap = 'butt';
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.setLineDash([]);
      }
      if (s.mode === 'edit' && m.mat === 'steel' && !m.road) {
        ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      }
      // コンクリートは、鉄と見分けやすいように粒の模様をつける
      if (s.mode === 'edit' && m.mat === 'concrete' && !m.road) {
        ctx.strokeStyle = 'rgba(51,65,85,.75)'; ctx.lineWidth = 2; ctx.setLineDash([2, 7]); ctx.lineCap = 'butt';
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.setLineDash([]);
      }
      if (s.mode === 'result' && ratio !== undefined && ratio >= 0.8) {
        this.badge((ax + bx) / 2, (ay + by) / 2, '!', color);
      }
      if (s.showRatios && s.mode === 'result' && ratio !== undefined) {
        ctx.font = '600 10px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
        const tx = (ax + bx) / 2, ty = (ay + by) / 2 - 8;
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.9)';
        ctx.strokeText(Math.round(ratio * 100) + '%', tx, ty);
        ctx.fillStyle = '#0f172a'; ctx.fillText(Math.round(ratio * 100) + '%', tx, ty);
        ctx.textBaseline = 'alphabetic';
      }
    }
  }

  badge(x, y, text, color) {
    const { ctx } = this;
    ctx.fillStyle = '#fff'; ctx.strokeStyle = color; ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = color; ctx.font = '800 10px system-ui,sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5); ctx.textBaseline = 'alphabetic';
  }

  drawNodes(s) {
    const { ctx } = this;
    const d = s.design;
    const r = Math.max(4.5, Math.min(7, this.view.s * 0.2));
    for (const n of d.nodes) {
      const p = s.pos.get(n.id);
      const x = this.sx(p[0]), y = this.sy(p[1]);
      const sel = s.selection?.type === 'node' && s.selection.id === n.id;
      const hov = s.hover?.type === 'node' && s.hover.id === n.id;
      const pend = s.pending === n.id;
      if (n.anchor) {
        if (n.support === 'roller') {
          ctx.fillStyle = '#475569';
          for (const dx of [-4, 4]) { ctx.beginPath(); ctx.arc(x + dx, y + r + 3, 2.6, 0, Math.PI * 2); ctx.fill(); }
        }
        ctx.beginPath(); ctx.arc(x, y, r + 2, 0, Math.PI * 2);
        ctx.fillStyle = n.support ? '#ef4444' : '#fff'; ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = n.support ? '#991b1b' : '#ef4444'; ctx.stroke();
        if (n.support === 'pin') { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, 2, 0, Math.PI * 2); ctx.fill(); }
      } else {
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = '#fff'; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = '#1e3a8a'; ctx.stroke();
      }
      if (sel || hov || pend) {
        ctx.beginPath(); ctx.arc(x, y, r + 6, 0, Math.PI * 2);
        ctx.strokeStyle = s.eraseMode && hov && !n.anchor ? 'rgba(220,38,38,.8)' : pend ? '#2563eb' : sel ? 'rgba(37,99,235,.8)' : 'rgba(37,99,235,.4)';
        ctx.lineWidth = 2.5; ctx.stroke();
      }
      if (s.unstableNode === n.id) {
        const pr = r + 10 + Math.sin(this.t * 6) * 3;
        ctx.beginPath(); ctx.arc(x, y, pr, 0, Math.PI * 2);
        ctx.strokeStyle = '#a21caf'; ctx.lineWidth = 3; ctx.setLineDash([5, 4]); ctx.stroke(); ctx.setLineDash([]);
      }
      if (s.isolated?.includes(n.id)) {
        ctx.beginPath(); ctx.arc(x, y, r + 5, 0, Math.PI * 2);
        ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2; ctx.setLineDash([3, 3]); ctx.stroke(); ctx.setLineDash([]);
      }
    }
  }

  drawPreview(p) {
    const { ctx } = this;
    if (p.kind === 'free') {
      // なぞった軌跡（細い線）と、できあがる部材（太い点線）
      ctx.strokeStyle = 'rgba(37,99,235,.35)'; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath();
      p.path.forEach(([x, y], i) => (i ? ctx.lineTo(this.sx(x), this.sy(y)) : ctx.moveTo(this.sx(x), this.sy(y))));
      ctx.stroke();
      if (p.pts.length > 1) {
        ctx.strokeStyle = p.road ? '#334155' : MATERIALS[p.mat].color; ctx.lineWidth = 5; ctx.setLineDash([8, 6]);
        ctx.beginPath();
        p.pts.forEach((q, i) => (i ? ctx.lineTo(this.sx(q.x), this.sy(q.y)) : ctx.moveTo(this.sx(q.x), this.sy(q.y))));
        ctx.stroke(); ctx.setLineDash([]);
      }
      for (const q of p.pts) {
        ctx.beginPath(); ctx.arc(this.sx(q.x), this.sy(q.y), q.id ? 7 : 5, 0, Math.PI * 2);
        ctx.fillStyle = q.id ? '#2563eb' : '#fff'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#2563eb'; ctx.stroke();
      }
      return;
    }
    const ax = this.sx(p.a[0]), ay = this.sy(p.a[1]), bx = this.sx(p.b[0]), by = this.sy(p.b[1]);
    ctx.strokeStyle = p.ok ? (p.road ? '#334155' : MATERIALS[p.mat].color) : '#dc2626';
    ctx.lineWidth = 5; ctx.setLineDash([8, 6]); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.arc(bx, by, 6, 0, Math.PI * 2); ctx.fillStyle = p.ok ? '#2563eb' : '#dc2626'; ctx.fill();
    const label = `${p.len.toFixed(1)} m` + (p.ok ? '' : '（長すぎ）');
    ctx.font = '700 12px system-ui,sans-serif'; ctx.textAlign = 'left';
    ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.strokeText(label, bx + 10, by - 10);
    ctx.fillStyle = p.ok ? '#1e3a8a' : '#b91c1c'; ctx.fillText(label, bx + 10, by - 10);
  }

  drawCar({ pose, vehicle, weightT }) {
    if (!pose) return;
    const { ctx } = this;
    const s = this.view.s;
    const L = vehicle.len, hgt = vehicle.kind === 'car' ? 1.4 : vehicle.kind === 'van' ? 1.8 : 2.6;
    ctx.save();
    ctx.translate(this.sx(pose.x), this.sy(pose.y));
    ctx.rotate(-pose.angle);
    const wr = 0.42 * s;
    const lift = wr + 0.05 * s;
    const body = (x, y, w, h, c, r = 3) => { ctx.fillStyle = c; ctx.beginPath(); ctx.roundRect(x * s, -(y + h) * s - lift, w * s, h * s, r); ctx.fill(); };
    const win = (x, y, w, h) => { ctx.fillStyle = '#e0f2fe'; ctx.fillRect(x * s, -(y + h) * s - lift, w * s, h * s); };
    const x0 = -L / 2;
    ctx.strokeStyle = 'rgba(15,23,42,.6)'; ctx.lineWidth = 1;
    if (vehicle.kind === 'car' || vehicle.kind === 'van') {
      body(x0, 0.15, L, hgt * 0.5, vehicle.color, 5);
      body(x0 + L * (vehicle.kind === 'van' ? 0.08 : 0.22), 0.15 + hgt * 0.45, L * (vehicle.kind === 'van' ? 0.8 : 0.55), hgt * 0.5, vehicle.color, 6);
      win(x0 + L * (vehicle.kind === 'van' ? 0.14 : 0.27), 0.25 + hgt * 0.5, L * (vehicle.kind === 'van' ? 0.68 : 0.45), hgt * 0.32);
    } else if (vehicle.kind === 'bus') {
      body(x0, 0.15, L, hgt, vehicle.color, 6);
      for (let i = 0; i < 6; i++) win(x0 + 0.5 + i * (L - 1) / 6, 0.15 + hgt * 0.5, (L - 1) / 6 - 0.25, hgt * 0.33);
    } else {
      const cab = Math.min(2.2, L * 0.28);
      body(x0 + L - cab, 0.15, cab, hgt * 0.85, '#e2e8f0', 5);
      win(x0 + L - cab + 0.35, 0.15 + hgt * 0.45, cab - 0.6, hgt * 0.3);
      if (vehicle.kind === 'dump') {
        body(x0, 0.4, L - cab - 0.2, hgt * 0.55, vehicle.color, 3);
        ctx.fillStyle = '#78350f'; ctx.beginPath();
        ctx.ellipse((x0 + (L - cab) / 2) * s, -(0.4 + hgt * 0.55) * s - lift, (L - cab) * 0.42 * s, 0.5 * s, 0, Math.PI, 0); ctx.fill();
      } else {
        body(x0, 0.4, L - cab - 0.2, hgt, vehicle.color, 3);
      }
    }
    ctx.fillStyle = '#1e293b';
    for (const wx of [-vehicle.wb / 2, vehicle.wb / 2]) {
      ctx.beginPath(); ctx.arc(wx * s, -wr, wr, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#94a3b8'; ctx.beginPath(); ctx.arc(wx * s, -wr, wr * 0.4, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = '#1e293b';
    }
    ctx.restore();
    const lx = this.sx(pose.x), ly = this.sy(pose.y) - (hgt + 0.9) * s - lift;
    ctx.font = '800 12px system-ui,sans-serif'; ctx.textAlign = 'center';
    ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.strokeText(`${weightT} t`, lx, ly);
    ctx.fillStyle = '#0f172a'; ctx.fillText(`${weightT} t`, lx, ly);
  }

  drawWeather(cond, dt, animate) {
    const { ctx, W, H } = this;
    const nRain = Math.round((cond.rain || 0) * 45);
    while (this.rain.length < nRain) this.rain.push({ x: Math.random() * W, y: Math.random() * H, v: 500 + Math.random() * 300 });
    this.rain.length = nRain;
    const windPx = (cond.windDir === 'left' ? -1 : 1) * (cond.wind || 0) * 8;
    ctx.strokeStyle = 'rgba(37,99,235,.42)'; ctx.lineWidth = 1.2;
    for (const p of this.rain) {
      if (animate) { p.y += p.v * dt; p.x += windPx * dt; }
      if (p.y > H) { p.y = -10; p.x = Math.random() * W; }
      if (p.x > W) p.x -= W; if (p.x < 0) p.x += W;
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(p.x - windPx * 0.02, p.y - 11); ctx.stroke();
    }
    const nWind = Math.round((cond.wind || 0) / 2);
    while (this.wind.length < nWind) this.wind.push({ x: Math.random() * W, y: Math.random() * H * 0.7, len: 30 + Math.random() * 50 });
    this.wind.length = nWind;
    const dir = cond.windDir === 'left' ? -1 : 1;
    ctx.strokeStyle = 'rgba(71,85,105,.45)'; ctx.lineWidth = 1.6; ctx.lineCap = 'round';
    for (const w of this.wind) {
      if (animate) w.x += dir * (180 + cond.wind * 12) * dt;
      if (w.x > W + 80) { w.x = -80; w.y = Math.random() * H * 0.7; }
      if (w.x < -80) { w.x = W + 80; w.y = Math.random() * H * 0.7; }
      const wave = Math.sin(w.x / 40 + w.y) * 3;
      ctx.beginPath(); ctx.moveTo(w.x, w.y + wave); ctx.quadraticCurveTo(w.x - dir * w.len / 2, w.y - 4, w.x - dir * w.len, w.y + wave); ctx.stroke();
    }
    if (cond.wind > 0) {
      ctx.fillStyle = 'rgba(30,41,59,.75)'; ctx.font = '700 12px system-ui,sans-serif';
      ctx.textAlign = dir > 0 ? 'left' : 'right';
      ctx.fillText(dir > 0 ? `風 ${cond.wind} kN →` : `← 風 ${cond.wind} kN`, dir > 0 ? 12 : W - 12, 22);
    }
    if (cond.rain > 0) {
      ctx.fillStyle = 'rgba(30,64,175,.85)'; ctx.font = '700 12px system-ui,sans-serif';
      ctx.textAlign = 'center'; ctx.fillText(`雨 ${cond.rain.toFixed(1)} kN/m`, W / 2, 22);
    }
  }

  drawOverlay(s) {
    const { ctx } = this;
    if (s.scaleLabel) {
      ctx.font = '600 11px system-ui,sans-serif'; ctx.textAlign = 'left';
      const text = s.scaleLabel;
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = 'rgba(255,255,255,.88)';
      ctx.beginPath(); ctx.roundRect(12, 44, tw + 14, 22, 6); ctx.fill();
      ctx.fillStyle = '#334155'; ctx.fillText(text, 19, 59);
    }
  }

  /** 当たり判定（画面座標） */
  hitTest(px, py, design, pos, touch) {
    const rn = touch ? 22 : 13, rm = touch ? 14 : 8;
    let best = null, bd = rn;
    for (const n of design.nodes) {
      const p = pos.get(n.id);
      const dd = Math.hypot(this.sx(p[0]) - px, this.sy(p[1]) - py);
      if (dd < bd) { bd = dd; best = { type: 'node', id: n.id }; }
    }
    if (best) return best;
    bd = rm;
    for (const m of design.members) {
      const a = pos.get(m.a), b = pos.get(m.b);
      const x1 = this.sx(a[0]), y1 = this.sy(a[1]), x2 = this.sx(b[0]), y2 = this.sy(b[1]);
      const dx = x2 - x1, dy = y2 - y1;
      const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy || 1)));
      const dd = Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
      if (dd < bd) { bd = dd; best = { type: 'member', id: m.id }; }
    }
    return best;
  }
}

export { getNode };
