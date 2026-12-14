// 引き継ぎコード：依頼ごとの点数・★・👑を、手で書き写せる20文字にする。UI や描画には依存しない。
// - サーバーを使わず、コードの文字そのものに記録を入れる。名前や橋の形は入らない
// - 仕組みは公開しているので、友だちのコードを使ったり、作りかえたりはできる。成績には使わない
// - 依頼の順番（MISSIONS）や点数の範囲を変えると、前のコードが読めなくなる。変えるときは VERSION を上げる
import { MISSIONS } from './data.js';
import { starsFor } from './mission.js';
import { hasCrown } from './answers.js';

const VERSION = 1n;
// 見まちがえやすい I・L・O・U は使わない
const CHARS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 20;
const CHECK_BITS = 20n; // 100ビットのうち、版3・記録77・検査20
const DATA_BITS = 77n;
// 依頼1つ分：0 = 未提出、1〜101 = 0〜100点、102〜202 = 0〜100点で👑つき
const STEPS = 203n;

/** 書き間違いを見つけるための値（FNV-1a を20ビットに縮めたもの） */
function checkOf(body) {
  let h = 0x811c9dc5;
  for (const ch of body.toString(32)) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193) >>> 0;
  return BigInt((h ^ (h >>> 20)) & 0xfffff);
}

/** 記録 → 引き継ぎコード（4文字ごとに「-」）。記録が1つもなければ null */
export function makeCode(progress) {
  let data = 0n, any = false;
  for (const m of MISSIONS) {
    const p = progress?.[m.id];
    const ok = p && Number.isInteger(p.best) && p.best >= 0 && p.best <= 100;
    if (ok) any = true;
    data = data * STEPS + BigInt(ok ? 1 + p.best + (hasCrown(m.id, p) ? 101 : 0) : 0);
  }
  if (!any) return null;
  const body = (VERSION << DATA_BITS) | data;
  let n = (body << CHECK_BITS) | checkOf(body), code = '';
  for (let i = 0; i < CODE_LENGTH; i++) { code = CHARS[Number(n & 31n)] + code; n >>= 5n; }
  return code.match(/.{4}/g).join('-');
}

/** 入力をそろえる（全角・小文字・空白・区切りのちがいは気にしない。I・L は 1、O は 0、U は V とみなす） */
function tidy(input) {
  return String(input).normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '')
    .replace(/[IL]/g, '1').replace(/O/g, '0').replace(/U/g, 'V');
}

/** 引き継ぎコード → 記録。{ ok: true, progress } か { ok: false, msg } */
export function readCode(input) {
  const s = tidy(input);
  if (s.length !== CODE_LENGTH) return { ok: false, msg: `コードは${CODE_LENGTH}文字です（いまは${s.length}文字）。` };
  let n = 0n;
  for (const ch of s) n = (n << 5n) | BigInt(CHARS.indexOf(ch));
  const body = n >> CHECK_BITS;
  let data = body & ((1n << DATA_BITS) - 1n);
  const wrong = { ok: false, msg: 'コードがちがいます。2とZ、5とS、8とBなどを見まちがえていないか、たしかめよう。' };
  if (checkOf(body) !== (n & ((1n << CHECK_BITS) - 1n)) || body >> DATA_BITS !== VERSION) return wrong;
  const progress = {};
  for (const m of [...MISSIONS].reverse()) {
    const v = Number(data % STEPS);
    data /= STEPS;
    if (!v) continue;
    const crown = v > 101, best = v - 1 - (crown ? 101 : 0);
    progress[m.id] = { best, stars: starsFor(best), crown };
  }
  return data === 0n && Object.keys(progress).length ? { ok: true, progress } : wrong;
}
