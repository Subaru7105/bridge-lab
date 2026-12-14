// ブラウザでの動作確認とアクセシビリティ検査（npm run e2e）
// - vercel.json と同じセキュリティヘッダーを付けて配信し、CSP で壊れないことも確かめる
// - Chrome の場所は CHROME_PATH で指定できる（未指定なら一般的な場所を探す）
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

// ---------- 静的サーバー（vercel.json のヘッダー付き） ----------
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
const headers = Object.fromEntries(vercel.headers[0].headers.map(h => [h.key, h.value]));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(ROOT, url === '/' ? 'index.html' : url);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { ...headers, 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/`;

function findChrome() {
  const cands = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  const hit = cands.find(p => fs.existsSync(p));
  if (!hit) throw new Error('Chrome が見つかりません。CHROME_PATH で場所を指定してください。');
  return hit;
}

// ---------- テストの道具 ----------
let pass = 0, fail = 0;
async function test(name, fn) {
  try { await fn(); pass++; console.log('  ok  ', name); }
  catch (e) { fail++; console.log('  FAIL', name, '\n       ', e.message); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }

const TEST_CODE = 'test-code';
const browser = await chromium.launch({ executablePath: findChrome() });

// テストの道具（axe の注入・待機）は CSP に止められるので、操作のテストは bypassCSP で行う。
// CSP そのものは、下の「CSP を有効にしたまま起動できる」テストで確かめる。
async function open(opts, enforceCsp = false, keepList = false) {
  const ctx = await browser.newContext({ ...opts, bypassCSP: !enforceCsp });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') page.errors.push(m.text()); });
  page.on('dialog', d => d.accept());
  // 先生用コードの本物はソースに書かない。テストではテスト用のコードの値に差しかえて配る
  await page.route('**/js/answers.js', async route => {
    const res = await route.fetch(), src = await res.text();
    await route.fulfill({ response: res, body: src.replace(/TEACHER_HASH = '[0-9a-f]{64}'/, `TEACHER_HASH = '${createHash('sha256').update(TEST_CODE).digest('hex')}'`) });
  });
  await page.goto(BASE);
  await page.waitForSelector('#bridgeCanvas');
  await page.waitForTimeout(300);
  // 初めて開くと依頼の一覧が出る。ふだんのテストはフリー設計で行う
  if (!keepList) await page.click('#dlg [data-act=free]');
  return { ctx, page };
}
const text = (page, sel) => page.locator(sel).innerText();
async function waitDone(page, ms = 30000) {
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('完了'), null, { timeout: ms });
}
/** 世界座標（m）→ 画面座標。render.js の fit() と同じ計算 */
async function toScreen(page, span = 20) {
  const box = await page.locator('#bridgeCanvas').boundingBox();
  const xr = span + 9, yr = 16.7;
  const s = Math.min(box.width / xr, box.height / yr);
  const ox = (box.width - xr * s) / 2 + 4.5 * s, oy = (box.height - yr * s) / 2 + 8.5 * s;
  return (x, y) => ({ x: box.x + ox + x * s, y: box.y + oy - y * s });
}
/** 下までスクロールしてもテスト走行が押せて、押すと橋が見える位置に戻ることを確かめる */
async function checkStickyHeader(page) {
  if (await page.locator('#resetBtn').isVisible()) await page.click('#resetBtn');
  await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }));
  await page.waitForTimeout(100);
  const r = await page.evaluate(() => {
    const onTop = id => {
      const b = document.getElementById(id).getBoundingClientRect();
      const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
      return b.top >= 0 && b.bottom <= innerHeight && !!hit?.closest('.topbar');
    };
    return { y: scrollY, start: onTop('startBtn'), mission: onTop('missionBtn'), cost: onTop('statCost') };
  });
  assert(r.y > 100, '下までスクロールできていない');
  assert(r.start && r.mission && r.cost, 'ヘッダーが残っていない: ' + JSON.stringify(r));
  await page.click('#startBtn');
  await page.waitForFunction(() => {
    const c = document.getElementById('bridgeCanvas').getBoundingClientRect();
    const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
    const seen = Math.min(c.bottom, innerHeight) - Math.max(c.top, top);
    return seen >= Math.min(c.height, innerHeight - top) * 0.7;
  }, null, { timeout: 5000 });
  await waitDone(page);
  await page.click('#resetBtn');
}
async function axeCheck(page) {
  // お知らせが消えていく途中（半透明）だと誤判定になるので、フェードが終わるまで待つ
  await page.waitForTimeout(400);
  await page.addScriptTag({ content: AXE });
  const r = await page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] })).violations
    .map(v => `${v.id}（${v.impact}）: ${v.nodes.slice(0, 3).map(n => n.target.join(' ') + ' ' + (n.any[0]?.message || '')).join(' / ')}`));
  return r;
}

// ---------- CSP ----------
console.log('■ セキュリティヘッダー（vercel.json）');
{
  const { ctx, page } = await open({ viewport: { width: 1440, height: 900 } }, true);
  await test('CSP を有効にしたまま起動でき、エラーが出ない', async () => {
    assert(+(await text(page, '#statCount')) === 19, '部材数が19本ではない');
    await page.click('#startBtn');
    await page.waitForTimeout(1500);
    assert((await text(page, '#status')).includes('試験中') || (await text(page, '#status')).includes('完了'), '試験が始まらない');
    assert(page.errors.length === 0, page.errors.join(' / '));
  });
  await ctx.close();
}

// ---------- PC ----------
console.log('■ PC（1440×900・マウス）');
{
  const { ctx, page } = await open({ viewport: { width: 1440, height: 900 } });

  await test('初めはボタンが少なく、「⚙ 詳細設定」で残りが出る（開いた状態は覚えている）', async () => {
    const shown = async sel => page.locator(sel).isVisible();
    for (const sel of ['[data-tool=free]', '[data-tool=erase]', '#undoBtn', '#roadToggle', '.matbtn[data-mat=wood]', '#presetSelect', '#startBtn', '#vehicleSelect'])
      assert(await shown(sel), `${sel} が見えない`);
    for (const sel of ['[data-tool=line]', '[data-tool=select]', '#redoBtn', '#clearBtn', '#condbar'])
      assert(!(await shown(sel)), `${sel} が初めから見えている`);
    await page.click('#advBtn');
    for (const sel of ['[data-tool=line]', '#clearBtn', '#condbar'])
      assert(await shown(sel), `${sel} が詳細設定で出ない`);
    await page.reload(); await page.waitForSelector('#bridgeCanvas');
    assert(await shown('#condbar'), '開いた状態が保たれない');
    // 直線を選んだまま閉じると、手描きにもどる
    await page.click('[data-tool=line]'); await page.click('#advBtn');
    assert(await page.locator('.tool.active').getAttribute('data-tool') === 'free', '手描きにもどらない');
    // キーボードで直線を選ぶと、詳細設定が開く
    await page.keyboard.press('l');
    assert(await shown('[data-tool=line]'), 'L キーで詳細設定が開かない');
    await page.keyboard.press('f');
  });
  await page.locator('#speed').fill('4');

  await test('起動すると標準の橋が表示され、エラーが出ない', async () => {
    assert(+(await text(page, '#statCount')) === 19, '部材数が19本ではない');
    assert((await text(page, '#result')).includes('準備OK'), '準備OKが出ない');
    assert(page.errors.length === 0, page.errors.join(' / '));
  });
  await test('軽自動車は渡りきる', async () => {
    await page.click('#startBtn'); await waitDone(page);
    assert((await text(page, '#result')).includes('渡りきった'), await text(page, '#result'));
  });
  await test('一時停止・再開ができる', async () => {
    await page.click('#startBtn'); await page.waitForTimeout(300);
    await page.click('#startBtn');
    assert((await text(page, '#status')).includes('一時停止'), '一時停止にならない');
    await page.click('#startBtn');
    assert((await text(page, '#status')).includes('試験中'), '再開しない');
    await waitDone(page);
  });
  await test('大型ダンプ30tでは部材が壊れて崩れる', async () => {
    await page.selectOption('#vehicleSelect', '7');
    await page.click('#startBtn'); await waitDone(page);
    const r = await text(page, '#result');
    assert(r.includes('崩れた') || r.includes('落ちて'), r);
    assert((await text(page, '#events')).includes('💥'), '破断の記録がない');
  });
  await test('試験の記録に結果が残る', async () => {
    assert(await page.locator('#history tbody tr').count() >= 3, '記録が3件未満');
  });
  await test('四角形だけの構造は「構造が不安定」と表示する', async () => {
    await page.click('#resetBtn');
    await page.selectOption('#presetSelect', 'frame');
    assert((await text(page, '#result')).includes('構造が不安定'), '不安定と出ない');
  });
  await test('手描き：なぞった曲線が約2 mごとの部材になり、両端が支点に吸着する', async () => {
    await page.click('#clearBtn');
    await page.click('[data-tool=free]');
    const P = await toScreen(page);
    // 支点から少し離れた所から始め、ゆるいアーチをなぞって右の支点の近くで離す
    const pts = [];
    for (let i = 0; i <= 40; i++) { const x = 0.3 + 19.4 * i / 40; pts.push(P(x, 1.5 * Math.sin(Math.PI * x / 20) + 0.25)); }
    await page.mouse.move(pts[0].x, pts[0].y); await page.mouse.down();
    for (const q of pts) await page.mouse.move(q.x, q.y);
    await page.mouse.up();
    const n = +(await text(page, '#statCount'));
    assert(n >= 8 && n <= 12, `部材数 ${n}（20 mを約2 mで区切ると約10本）`);
    // 両端が支点につながっていれば「孤立した点」の警告は出ず、構造は（線だけなので）不安定と判定される
    assert((await text(page, '#result')).includes('構造が不安定'), await text(page, '#result'));
    await page.click('#undoBtn');
    assert(+(await text(page, '#statCount')) === 0, '1回の「戻る」で全部消えない');
  });
  await test('手描き：マウスを速く動かしても（位置の通知が少なくても）まっすぐな線が等間隔に分かれる', async () => {
    await page.click('#clearBtn');
    await page.click('[data-tool=free]');
    const P = await toScreen(page);
    // 途中の通知を3回だけにして、速いマウス操作をまねる
    await page.mouse.move(P(2, 4).x, P(2, 4).y); await page.mouse.down();
    await page.mouse.move(P(6.3, 4).x, P(6.3, 4).y);
    await page.mouse.move(P(13.1, 4).x, P(13.1, 4).y);
    await page.mouse.move(P(18, 4).x, P(18, 4).y);
    await page.mouse.up();
    const d = await page.evaluate(() => JSON.parse(localStorage.getItem('bridge-lab-v2')).design);
    const lens = d.members.map(m => {
      const a = d.nodes.find(n => n.id === m.a), b = d.nodes.find(n => n.id === m.b);
      return Math.hypot(a.x - b.x, a.y - b.y);
    });
    assert(lens.length === 2, `部材数 ${lens.length}（16 mのまっすぐな線は、上限10 mに収まる2本）`);
    const spread = Math.max(...lens) - Math.min(...lens);
    assert(spread <= 0.25, `部材の長さがそろっていない: ${lens.map(v => v.toFixed(2)).join(', ')}`);
    await page.click('#undoBtn');
  });
  await test('手描き：道路だけだと、支えのない点と直し方が出る。ジグザグと上の横線を足すと「準備OK」になる', async () => {
    await page.click('#missionBtn'); await page.click('#dlg [data-arg=park]'); await page.click('#dlg .primary');
    const P = await toScreen(page, 12);
    const draw = async pts => {
      await page.mouse.move(P(...pts[0]).x, P(...pts[0]).y); await page.mouse.down();
      for (const q of pts.slice(1)) await page.mouse.move(P(...q).x, P(...q).y, { steps: 15 });
      await page.mouse.up();
    };
    await page.click('.matbtn[data-mat=wood]');
    await page.locator('#roadToggle').check();
    await draw([[0, 0], [12, 0]]);
    const t = await text(page, '#result');
    assert(t.includes('支える部材がありません') && t.includes('三角形を作りましょう'), t);
    assert((await text(page, '#resultShort')).includes('支えのない点'), '橋の図の中に理由が出ない: ' + await text(page, '#resultShort'));
    assert(!(await page.locator('#roadToggle').isChecked()), '道路がつながっても「道路面」がオフにならない');
    assert((await text(page, '#toast')).includes('道路が端までつながりました'), 'お知らせが出ない: ' + await text(page, '#toast'));
    await draw([[0, 0], [2, 3], [4, 0.2], [6, 3.2], [8, -0.2], [10, 3], [12, 0]]);
    await draw([[2, 3], [10, 3]]);
    assert(+(await text(page, '#statCount')) === 11, '部材数 ' + await text(page, '#statCount'));
    assert((await text(page, '#result')).includes('準備OK'), await text(page, '#result'));
    await page.click('#clearBtn');
    assert(await page.locator('#roadToggle').isChecked(), '全消去しても「道路面」がオンにもどらない');
    await page.click('#missionBtn'); await page.click('#dlg [data-act=free]');
  });
  await test('材料を変えると「今ある部材もすべて変える」ボタンが出て、押すと全部変わる', async () => {
    await page.selectOption('#presetSelect', 'warren');
    await page.click('.matbtn[data-mat=wood]');
    await page.selectOption('#presetSelect', 'warren'); // 木材で作り直す
    const before = await text(page, '#statCost');
    await page.click('.matbtn[data-mat=cfrp]');
    const t = page.locator('#toast');
    assert((await t.innerText()).includes('今ある橋はそのまま'), 'お知らせが出ない: ' + await t.innerText());
    assert(await text(page, '#statCost') === before, 'ボタンを押す前に橋が変わった');
    await t.locator('button').click();
    const d = await page.evaluate(() => JSON.parse(localStorage.getItem('bridge-lab-v2')).design);
    assert(d.members.every(m => m.mat === 'cfrp'), '全部がカーボンにならない');
    assert(await text(page, '#statCost') !== before, 'コストが変わらない');
    await page.click('#undoBtn');
    const d2 = await page.evaluate(() => JSON.parse(localStorage.getItem('bridge-lab-v2')).design);
    assert(d2.members.every(m => m.mat === 'wood'), '1回の「戻る」で木材にもどらない');
  });
  await test('構造サンプル：曲弦トラスはフリー設計だけで選べ、ハウトラスは出ない。行き来しても正しく切りかわる', async () => {
    const ids = () => page.$$eval('#presetSelect option', o => o.map(x => x.value).filter(Boolean).join());
    const free = 'warren,pratt,curved,arch,frame,deck,empty';
    assert(await ids() === free, 'フリー設計：' + await ids());
    await page.selectOption('#presetSelect', 'curved');
    assert((await text(page, '#toast')).includes('中央を高くした形'), await text(page, '#toast'));
    assert((await text(page, '#result')).includes('準備OK'), await text(page, '#result'));
    await page.click('#missionBtn'); await page.click('#dlg [data-arg=park]'); await page.click('#dlg .primary');
    assert(await ids() === 'warren,pratt,arch,frame,deck,empty', '依頼：' + await ids());
    await page.click('#missionBtn'); await page.click('#dlg [data-act=free]');
    assert(await ids() === free, 'フリー設計にもどったあと：' + await ids());
    await page.selectOption('#presetSelect', 'warren');
  });
  await test('コンクリート：引っぱりと押しの強さが別々に出る。全部コンクリートだと壊れ、引っぱりに弱いと説明が出る', async () => {
    await page.click('.matbtn[data-mat=concrete]');
    const info = await text(page, '#matinfo');
    assert(info.includes('引っぱり 48 kN／押し 480 kN') && info.includes('鉄筋'), info);
    await page.selectOption('#presetSelect', 'warren');
    await page.click('#startBtn');
    await page.waitForFunction(() => /崩れた|壊れた|渡りきった/.test(document.querySelector('#result').innerText), null, { timeout: 60000 });
    const t = await text(page, '#result');
    assert(t.includes('コンクリートは引っぱる力に弱い'), t);
    await page.click('#resetBtn');
    await page.click('.matbtn[data-mat=wood]');
    await page.selectOption('#presetSelect', 'warren');
  });
  await test('直線ツールのドラッグで部材を描ける', async () => {
    await page.click('#clearBtn');
    await page.click('[data-tool=line]');
    const P = await toScreen(page);
    const drag = async (a, b) => { await page.mouse.move(P(...a).x, P(...a).y); await page.mouse.down(); await page.mouse.move(P(...b).x, P(...b).y, { steps: 6 }); await page.mouse.up(); };
    for (let x = 0; x < 20; x += 5) await drag([x, 0], [x + 5, 0]);
    assert(!(await page.locator('#roadToggle').isChecked()), '道路がつながっても「道路面」がオフにならない');
    for (let x = 0; x < 20; x += 5) { await drag([x, 0], [x + 2.5, 3]); await drag([x + 2.5, 3], [x + 5, 0]); }
    for (let x = 2.5; x < 17.5; x += 5) await drag([x, 3], [x + 5, 3]);
    assert(+(await text(page, '#statCount')) === 15, '部材数 ' + await text(page, '#statCount'));
    assert((await text(page, '#result')).includes('準備OK'), await text(page, '#result'));
  });
  await test('節点をドラッグで動かせる・元に戻せる', async () => {
    await page.click('[data-tool=select]');
    const P = await toScreen(page);
    await page.mouse.move(P(7.5, 3).x, P(7.5, 3).y); await page.mouse.down();
    await page.mouse.move(P(7.5, 4.5).x, P(7.5, 4.5).y, { steps: 6 }); await page.mouse.up();
    assert((await text(page, '#selection')).includes('y = 4.50'), await text(page, '#selection'));
    await page.click('#undoBtn');
    await page.mouse.click(P(7.5, 3).x, P(7.5, 3).y);
    assert((await text(page, '#selection')).includes('y = 3.00'), '元に戻らない');
  });
  await test('消去ツールで部材と節点を消せる（節点を消すとつながる部材も消える）', async () => {
    await page.click('[data-tool=erase]');
    const P = await toScreen(page);
    const n0 = +(await text(page, '#statCount'));
    await page.mouse.click(P(15, 3).x, P(15, 3).y); // 上弦材の中央
    const n1 = +(await text(page, '#statCount'));
    assert(n1 === n0 - 1, `部材 ${n0}→${n1}`);
    await page.mouse.click(P(17.5, 3).x, P(17.5, 3).y); // 右端の上の節点（残り2本の斜材）
    const n2 = +(await text(page, '#statCount'));
    assert(n2 === n1 - 2, `節点削除 ${n1}→${n2}`);
    await page.click('#undoBtn'); await page.click('#undoBtn');
    assert(+(await text(page, '#statCount')) === n0, '元に戻らない');
  });
  await test('部材の材料を変えるとコストが変わる', async () => {
    const before = await text(page, '#statCost');
    await page.click('[data-tool=select]');
    const P = await toScreen(page);
    await page.mouse.click(P(10, 3).x, P(10, 3).y); // 上弦材
    await page.selectOption('#selMat', 'steel');
    assert(await text(page, '#statCost') !== before, 'コストが変わらない');
  });
  await test('「標準の橋」に戻せる', async () => {
    await page.selectOption('#presetSelect', 'warren');
    assert(+(await text(page, '#statCount')) === 19, '部材数が19本ではない');
  });
  await test('消去モード中は帯が出て、帯のボタンで手描きにもどる', async () => {
    await page.click('[data-tool=erase]');
    assert(await page.locator('#eraseBar').isVisible(), '消去モードの帯が出ない');
    assert(await page.locator('#canvaswrap.erasing').count() === 1, '枠が赤くならない');
    await page.click('#eraseExit');
    assert(await page.locator('.tool.active').getAttribute('data-tool') === 'free', '手描きにもどらない');
    assert(!(await page.locator('#eraseBar').isVisible()), '帯が消えない');
  });
  await test('消去モードで何もない所をなぞると「手描きにもどる」ボタンが出る', async () => {
    await page.click('[data-tool=erase]');
    const P = await toScreen(page);
    const before = await text(page, '#statCount');
    await page.mouse.move(P(4, 7).x, P(4, 7).y); await page.mouse.down();
    await page.mouse.move(P(12, 7.5).x, P(12, 7.5).y, { steps: 8 }); await page.mouse.up();
    assert(await text(page, '#statCount') === before, '何か消えてしまった');
    const t = page.locator('#toast');
    assert((await t.innerText()).includes('消去」モード'), 'お知らせが出ない: ' + await t.innerText());
    await t.locator('button').click();
    assert(await page.locator('.tool.active').getAttribute('data-tool') === 'free', '手描きにもどらない');
  });
  await test('手描きのまま線をタップすると「消す」ボタンが出て、消せる', async () => {
    const P = await toScreen(page);
    const n0 = +(await text(page, '#statCount'));
    await page.mouse.click(P(8, 4).x, P(8, 4).y); // 上弦材の中央
    assert(await page.locator('#selCard').isVisible(), '選択のポップアップが出ない');
    await page.click('#selDel');
    assert(+(await text(page, '#statCount')) === n0 - 1, '消えない');
    assert(!(await page.locator('#selCard').isVisible()), 'ポップアップが閉じない');
    await page.click('#undoBtn');
  });
  await test('スクロールしてもヘッダーが残り、走行を始めると橋が見える位置に戻る', () => checkStickyHeader(page));
  let freeCount = 0;
  await test('依頼を選ぶと依頼書が出て、条件が依頼どおりになる（車・谷の幅は変えられない）', async () => {
    freeCount = +(await text(page, '#statCount'));
    await page.click('#missionBtn');
    assert(await page.locator('#dlg .mcard').count() === 5, '依頼が5つない');
    await page.click('#dlg [data-arg=park]');
    assert((await text(page, '#dlg')).includes('依頼書'), '依頼書が出ない');
    await page.click('#dlg .primary');
    assert(!(await page.locator('#dlg').isVisible()), '依頼書が閉じない');
    const brief = await text(page, '#brief');
    assert(brief.includes('谷 12 m') && brief.includes('軽自動車'), '依頼の帯: ' + brief);
    assert(+(await text(page, '#statCount')) === 0, '依頼は空の状態から始まらない');
    for (const sel of ['#vehicleSelect', '#weight', '#rain', '#spanSelect', '#bucklingToggle'])
      assert(!(await page.locator(sel).isVisible()), `${sel} が依頼中も見えている`);
  });
  await test('依頼：渡れたら提出でき、依頼主の評価（点数・星）が出て、一覧に自己ベストが残る', async () => {
    await page.click('.matbtn[data-mat=wood]');
    await page.selectOption('#presetSelect', 'pratt');
    await page.click('#startBtn'); await waitDone(page);
    await page.waitForSelector('#dlg [data-act=submit]');
    assert((await text(page, '#dlg')).includes('提出しますか'), '提出するか聞かれない');
    await page.click('#dlg [data-act=submit]');
    const total = await text(page, '#dlg .etotal');
    assert(/\d+ \/ 100/.test(total), '点数が出ない: ' + total);
    assert((await text(page, '#dlg .estars')).includes('★'), '星が出ない');
    assert((await text(page, '#dlg')).includes('耐用年数'), '耐用年数が出ない');
    const story = await text(page, '#dlg .story');
    assert(story.includes('本物の橋では？') && story.includes('三角形') && story.includes('試してみよう'), '「本物の橋では？」が出ない: ' + story);
    const v = await axeCheck(page);
    assert(v.length === 0, '評価画面のアクセシビリティ: ' + v.join('\n        '));
    await page.click('#dlg [data-act=list]');
    assert((await text(page, '#dlg [data-arg=park]')).includes('点'), '自己ベストが一覧に出ない');
    await page.click('#dlg .dlg-head [data-act=close]');
  });
  await test('回答例：★1以上をとった依頼だけ見られる。走らせても、自分の設計は変わらない', async () => {
    if (await page.locator('#resetBtn').isVisible()) await page.click('#resetBtn');
    await page.click('#missionBtn');
    assert(await page.locator('#dlg [data-arg=park] [aria-label="回答例ごえ"]').count() === 0, 'サンプルのままなのに👑がつく');
    await page.click('#dlg [data-arg=farm]');
    assert(await page.locator('#dlg [data-act=answer]').count() === 0, '未提出の依頼の回答例が見えてしまう');
    await page.click('#dlg .primary');
    await page.click('#missionBtn'); await page.click('#dlg [data-arg=park]');
    const before = await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('bridge-lab-v2')).design));
    await page.click('#dlg [data-act=answer]');
    const t = await text(page, '#dlg');
    assert(t.includes('89 点') && t.includes('工夫') && t.includes('天然木材 7本'), t);
    const v = await axeCheck(page);
    assert(v.length === 0, '回答例のアクセシビリティ: ' + v.join('\n        '));
    await page.click('#ansRun');
    await page.waitForFunction(() => document.getElementById('ansRun').textContent.includes('もう一度'), null, { timeout: 30000 });
    assert(await page.locator('#dlg [data-act=submit]').count() === 0, '回答例を提出できてしまう');
    await page.click('#dlg .btnrow [data-act=close]');
    assert(await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('bridge-lab-v2')).design)) === before, '自分の設計が変わった');
  });
  await test('👑：サンプルの部材を1本ちがう材料にして回答例をこえると、つく', async () => {
    await page.evaluate(() => {
      const k = 'bridge-lab-v2', data = JSON.parse(localStorage.getItem(k));
      const d = data.designs.park; d.members.find(m => !m.road).mat = 'glulam'; data.design = d;
      localStorage.setItem(k, JSON.stringify(data));
    });
    await page.reload(); await page.waitForSelector('#bridgeCanvas');
    await page.click('#startBtn'); await waitDone(page);
    await page.click('#dlg [data-act=submit]');
    assert(await page.locator('#dlg .crown').isVisible(), await text(page, '#dlg'));
    await page.click('#dlg [data-act=list]');
    assert(await page.locator('#dlg [data-arg=park] [aria-label="回答例ごえ"]').count() === 1, '一覧に👑が出ない');
    await page.click('#dlg .dlg-head [data-act=close]');
  });
  await test('色分けを「引っぱり・押し」に切りかえられる', async () => {
    await page.click('[data-color=force]');
    assert(await page.locator('#legendForce').isVisible() && !(await page.locator('#legendRatio').isVisible()), '凡例が切りかわらない');
    const v = await axeCheck(page);
    assert(v.length === 0, v.join('\n        '));
    await page.click('[data-color=ratio]');
    assert(await page.locator('#legendRatio').isVisible(), '凡例がもどらない');
  });
  await test('先生用コード：ちがうコードは通らず、合えば全部の依頼の回答例を見られる。終わると元にもどる', async () => {
    await page.click('#missionBtn'); await page.click('#dlg [data-act=teacher]');
    await page.fill('#teacherCode', 'chigau'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('teacherMsg')?.textContent.includes('ちがいます'));
    const v = await axeCheck(page);
    assert(v.length === 0, '入力画面のアクセシビリティ: ' + v.join('\n        '));
    await page.fill('#teacherCode', ' Test-Code '); await page.keyboard.press('Enter');
    await page.waitForSelector('#dlg .teacherrow .on');
    const ids = await page.locator('#dlg .mcard').evaluateAll(a => a.map(x => x.dataset.arg));
    assert(ids.length === 10, '依頼が10個見えない: ' + ids.length);
    for (const id of ids) {
      if (id !== ids[0]) await page.click('#missionBtn');
      await page.click(`#dlg [data-arg=${id}]`);
      await page.click('#dlg [data-act=answer]');
      assert(/8[5-9] 点|90 点/.test(await text(page, '#dlg .anstotal')), id + ' の点数: ' + await text(page, '#dlg .anstotal'));
      await page.click('#dlg .btnrow [data-act=close]');
    }
    await page.click('#missionBtn'); await page.click('#dlg [data-act=teacher-off]');
    assert(await page.locator('#dlg .locked').isVisible(), '終わってもチャレンジが開いたまま');
    await page.click('#dlg .dlg-head [data-act=close]');
  });
  await test('依頼：渡れない橋は提出できない', async () => {
    await page.click('#missionBtn');
    await page.click('#dlg [data-arg=quarry]');
    await page.click('#dlg .primary');
    await page.selectOption('#presetSelect', 'warren'); // 木材のまま。ダンプ30tには耐えられない
    await page.click('#startBtn'); await waitDone(page);
    await page.waitForSelector('#dlg[open]');
    assert((await text(page, '#dlg')).includes('提出できません'), await text(page, '#dlg'));
    assert(await page.locator('#dlg [data-act=submit]').count() === 0, '提出ボタンが出ている');
    await page.click('#dlg .primary');
  });
  await test('チャレンジは、Lv5 で★1以上をとるまで鍵がかかっている', async () => {
    await page.click('#resetBtn');
    await page.click('#missionBtn');
    assert(await page.locator('#dlg .locked').isVisible(), '鍵の説明が出ない');
    assert(await page.locator('#dlg [data-arg=resort]').count() === 0, 'チャレンジが選べてしまう');
    await page.click('#dlg .dlg-head [data-act=close]');
    // Lv5 で★1をとった状態にして読み込み直す
    await page.evaluate(() => {
      const k = 'bridge-lab-v2', data = JSON.parse(localStorage.getItem(k));
      data.progress.quarry = { best: 50, stars: 1 };
      localStorage.setItem(k, JSON.stringify(data));
    });
    await page.reload(); await page.waitForSelector('#bridgeCanvas');
    await page.click('#missionBtn');
    assert(await page.locator('#dlg .mcard.challenge').count() === 5, 'チャレンジが5つ出ない');
  });
  await test('チャレンジ：縛りが依頼書と帯に出て、使えない材料は選べない（Lv6 木の橋）', async () => {
    await page.click('#dlg [data-arg=resort]');
    assert((await text(page, '#dlg')).includes('天然木材・集成材だけ'), '依頼書に縛りが出ない');
    await page.click('#dlg .primary');
    assert(await page.locator('.matbtn[data-mat=steel]').isDisabled(), '鉄が選べてしまう');
    assert(await page.locator('.matbtn[data-mat=cfrp]').isDisabled(), 'カーボンが選べてしまう');
    assert(await page.locator('.matbtn[data-mat=concrete]').isDisabled(), 'コンクリートが選べてしまう');
    assert(!(await page.locator('.matbtn[data-mat=glulam]').isDisabled()), '集成材が選べない');
    assert((await text(page, '#brief')).includes('🔒'), '帯に縛りが出ない');
  });
  await test('チャレンジ：Lv8 は部材の本数が帯に出て、こえると赤くなる', async () => {
    await page.click('#missionBtn');
    await page.click('#dlg [data-arg=rush]');
    await page.click('#dlg .primary');
    await page.selectOption('#presetSelect', 'warren'); // 19本 > 13本
    const chip = page.locator('#brief .rule');
    assert((await chip.innerText()).includes('19 / 13'), await chip.innerText());
    assert(await page.locator('#brief .rule.over').count() === 1, '赤くならない');
  });
  await test('チャレンジ：Lv9 は崖の上の支点が「固定しない」になり、変えられない', async () => {
    await page.click('#missionBtn');
    await page.click('#dlg [data-arg=cliff]');
    await page.click('#dlg .primary');
    const d = await page.evaluate(() => JSON.parse(localStorage.getItem('bridge-lab-v2')).design);
    assert(d.span === 24, '谷の幅が 24 m ではない');
    assert(['L1', 'R1'].every(id => !d.nodes.find(n => n.id === id).support), '上の支点が固定されたまま');
    assert(d.nodes.find(n => n.id === 'L2').support === 'pin', '中腹の支点が使えない');
    const v = await axeCheck(page);
    assert(v.length === 0, v.join(' / '));
  });
  await test('フリー設計にもどると、前の設計と条件がもどる。依頼の設計も残っている', async () => {
    if (await page.locator('#resetBtn').isVisible()) await page.click('#resetBtn');
    await page.click('#missionBtn');
    await page.click('#dlg [data-act=free]');
    assert(+(await text(page, '#statCount')) === freeCount, `部材数 ${await text(page, '#statCount')}（もとは ${freeCount}）`);
    assert(await page.locator('#vehicleSelect').isVisible(), '車の選択がもどらない');
    assert(!(await page.locator('#brief').isVisible()), '依頼の帯が残っている');
    await page.click('#missionBtn');
    await page.click('#dlg [data-arg=park]');
    await page.click('#dlg .primary');
    assert(+(await text(page, '#statCount')) > 0, '依頼の設計が消えた');
    await page.click('#missionBtn');
    await page.click('#dlg [data-act=free]');
  });
  await test('アクセシビリティ（axe-core, WCAG 2 A/AA）', async () => {
    const v = await axeCheck(page);
    assert(v.length === 0, v.join('\n        '));
  });
  let handCode = '';
  await test('引き継ぎコード：コードが出て、書き間違いには理由が出る', async () => {
    await page.click('#missionBtn'); await page.click('#dlg [data-act=handoff]');
    handCode = await text(page, '#handCode');
    assert(/^([0-9A-Z]{4}-){4}[0-9A-Z]{4}$/.test(handCode), `コードの形がちがう：${handCode}`);
    let v = await axeCheck(page); assert(v.length === 0, v.join(' / '));
    await page.fill('#handInput', handCode.slice(0, -1)); await page.press('#handInput', 'Enter');
    assert((await text(page, '#handMsg')).includes('19文字'), await text(page, '#handMsg'));
    await page.fill('#handInput', handCode.slice(0, -1) + (handCode.endsWith('2') ? '3' : '2')); await page.press('#handInput', 'Enter');
    assert((await text(page, '#handMsg')).includes('ちがいます'), await text(page, '#handMsg'));
    v = await axeCheck(page); assert(v.length === 0, v.join(' / '));
    await page.click('#dlg .iconbtn');
  });
  await test('引き継ぎコード：何もない別の端末で入れると、点数・★・👑とチャレンジの解放がもどる', async () => {
    const bests = p => p.locator('#dlg .mcard .best').allInnerTexts();
    await page.click('#missionBtn');
    const want = await bests(page);
    await page.click('#dlg .iconbtn');
    const b = await open({ viewport: { width: 390, height: 844 } }, false, true);
    await b.page.click('#dlg [data-act=handoff]');
    assert(await b.page.locator('#handCode').count() === 0, '記録がないのにコードが出た');
    await b.page.fill('#handInput', handCode.toLowerCase().replace(/-/g, ' ')); await b.page.press('#handInput', 'Enter');
    await b.page.waitForSelector('#handOk');
    assert(!(await text(b.page, '#dlg')).includes('置きかわります'), '記録がないのに、置きかえの注意が出た');
    const v = await axeCheck(b.page); assert(v.length === 0, v.join(' / '));
    await b.page.click('#handOk');
    const got = await bests(b.page);
    assert(JSON.stringify(got) === JSON.stringify(want), `${got} / もとは ${want}`);
    await b.page.reload(); await b.page.waitForSelector('#bridgeCanvas');
    await b.page.click('#missionBtn');
    assert(JSON.stringify(await bests(b.page)) === JSON.stringify(want), '開き直すと消えた');
    // 記録のある端末では注意が出て、やめれば変わらない
    await b.page.click('#dlg [data-act=handoff]');
    assert(await text(b.page, '#handCode') === handCode, '引き継いだあとのコードがちがう');
    const d = await b.page.locator('#handCode').evaluate(e => [e.scrollWidth - e.clientWidth, e.getBoundingClientRect().height]);
    assert(d[0] <= 0 && d[1] < 60, `コードが1行におさまらない（${d}）`);
    await b.page.fill('#handInput', handCode); await b.page.press('#handInput', 'Enter');
    assert((await text(b.page, '#dlg')).includes('置きかわります'), '置きかえの注意が出ない');
    await b.page.click('#dlg .btnrow [data-act=handoff]');
    assert(await b.page.locator('#handInput').isVisible(), 'やめても入力にもどらない');
    assert(b.page.errors.length === 0, b.page.errors.join(' / '));
    await b.ctx.close();
  });
  await test('はじめからにする：やめると残り、消すと設計・点数・記録がなくなって依頼の一覧から始まる', async () => {
    await page.click('#missionBtn'); await page.click('#dlg [data-act=wipe]');
    const v = await axeCheck(page);
    assert(v.length === 0, v.join('\n        '));
    await page.click('#dlg .btnrow [data-act=list]');
    assert((await text(page, '#dlg [data-arg=park]')).includes('点'), 'やめたのに点数が消えた');
    await page.click('#dlg [data-act=wipe]');
    await Promise.all([page.waitForNavigation(), page.click('#dlg [data-act=wipe-ok]')]);
    await page.waitForSelector('#dlg[open]');
    assert((await text(page, '#dlg [data-arg=park]')).includes('未提出'), '点数が残っている');
    assert(await page.locator('#dlg .locked').isVisible(), 'チャレンジが開いたまま');
    await page.click('#dlg [data-arg=park]'); await page.click('#dlg .primary');
    assert(await text(page, '#statCount') === '0', '前の人の設計が残っている');
    assert((await text(page, '#history')).includes('試験をすると'), '試験の記録が残っている');
    await page.click('#missionBtn'); await page.click('#dlg [data-act=free]');
  });
  await test('最後までコンソールエラーなし', async () => { assert(page.errors.length === 0, page.errors.join(' / ')); });
  await ctx.close();
}

// ---------- スマートフォン ----------
console.log('■ スマートフォン（390×844・タッチ）');
{
  const { ctx, page } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, false, true);
  await test('初めて開くと依頼の一覧が出て、画面からはみ出さない', async () => {
    assert(await page.locator('#dlg').isVisible(), '依頼の一覧が出ない');
    assert(await page.locator('#dlg .mcard').count() === 5, '依頼が5つない');
    const box = await page.locator('#dlg').boundingBox();
    assert(box.x >= 0 && box.x + box.width <= 390, `一覧がはみ出している（${box.x}〜${box.x + box.width}）`);
    const v = await axeCheck(page);
    assert(v.length === 0, v.join('\n        '));
    await page.tap('#dlg [data-act=free]');
  });
  await test('横スクロールが出ない', async () => {
    assert(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '横にはみ出している');
  });
  await test('初めは詳細設定がしまわれていて、タップで開ける', async () => {
    assert(!(await page.locator('#condbar').isVisible()), '条件のバーが初めから見えている');
    await page.tap('#advBtn');
    assert(await page.locator('#condbar').isVisible(), '詳細設定が開かない');
    assert(await page.evaluate(() => document.documentElement.scrollWidth) <= 390, '開くと横にはみ出す');
  });
  await test('指のドラッグで部材を描き、タップで節点を置ける（直線ツール）', async () => {
    await page.click('#clearBtn');
    await page.tap('[data-tool=line]');
    const P = await toScreen(page);
    const cdp = await ctx.newCDPSession(page);
    const drag = async (a, b) => {
      const A = P(...a), B = P(...b);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [A] });
      for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: A.x + (B.x - A.x) * i / 6, y: A.y + (B.y - A.y) * i / 6 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await drag([0, 0], [10, 0]); await drag([10, 0], [20, 0]);
    assert(+(await text(page, '#statCount')) === 2, '部材数 ' + await text(page, '#statCount'));
    const t1 = P(5, 4), t2 = P(15, 4);
    await page.touchscreen.tap(t1.x, t1.y); await page.touchscreen.tap(t2.x, t2.y);
    assert(+(await text(page, '#statCount')) === 3, 'タップでつながらない');
  });
  await test('タップで試験を走らせられる', async () => {
    await page.selectOption('#presetSelect', 'warren');
    await page.locator('#speed').fill('4');
    await page.tap('#startBtn'); await waitDone(page);
    assert((await text(page, '#result')).includes('渡りきった'), await text(page, '#result'));
  });
  await test('走行中も走行後も横にはみ出さず、上のボタンが画面に収まる（幅320〜430px）', async () => {
    const check = async when => {
      for (const width of [320, 360, 390, 430]) {
        await page.setViewportSize({ width, height: 844 });
        const r = await page.evaluate(() => ({
          over: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          right: Math.max(...[...document.querySelectorAll('.runbox > *')].map(e => e.getBoundingClientRect().right)),
          car: document.querySelector('#vehicleSelect').offsetWidth, min: document.querySelector('#vehicleSelect').disabled ? 40 : 54,
          h: document.querySelector('.runbox').offsetHeight,
        }));
        assert(r.over <= 0 && r.right <= width, `${when} 幅${width}px：はみ出し ${r.over}px、ボタンの右端 ${Math.round(r.right)}px`);
        assert(r.car >= r.min, `${when} 幅${width}px：車の選択欄が ${r.car}px までつぶれている`);
        assert(width < 360 || r.h < 60, `${when} 幅${width}px：ボタンが2段になり、橋の図の位置が動く`);
      }
      await page.setViewportSize({ width: 390, height: 844 });
    };
    await check('走行後');
    await page.tap('#startBtn'); await check('走行中');
    await waitDone(page);
  });
  await test('色分けの切りかえは試験のあとに出て、設計中は隠れる（中腹の支点にかぶらない）', async () => {
    assert(await page.locator('[data-color=force]').isVisible(), '試験のあとに切りかえが出ない');
    await page.tap('#resetBtn');
    assert(!(await page.locator('[data-color=force]').isVisible()), '設計中も出ている');
    await page.tap('#missionBtn'); await page.tap('#dlg [data-arg=park]'); await page.tap('#dlg .primary');
    const P = await toScreen(page, 12), m = await page.locator('#monitor').boundingBox();
    for (const x of [-0.48, 12.48]) {
      const q = P(x, -3), r = 14;
      assert(q.y + r <= m.y || q.x - r >= m.x + m.width || q.x + r <= m.x, `支点 (${Math.round(q.x)}, ${Math.round(q.y)}) に表示がかぶる（上端 ${Math.round(m.y)}）`);
    }
    await page.tap('#missionBtn'); await page.tap('#dlg [data-act=free]');
  });
  await test('スクロールしても操作と数値が残り、走行を始めると橋が見える位置に戻る', () => checkStickyHeader(page));
  await test('アクセシビリティ（axe-core, WCAG 2 A/AA）', async () => {
    const v = await axeCheck(page);
    assert(v.length === 0, v.join('\n        '));
  });
  await test('コンソールエラーなし', async () => { assert(page.errors.length === 0, page.errors.join(' / ')); });
  await ctx.close();
}

await browser.close();
server.close();
console.log(`\n${pass} 件成功、${fail} 件失敗`);
process.exitCode = fail ? 1 : 0;
