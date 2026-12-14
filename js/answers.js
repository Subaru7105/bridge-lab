// 回答例（1つの依頼に1つ）。UI や描画には依存しない。
// - 「正解」ではなく、85〜90点の設計の例。これをこえると「回答例ごえ」になる
// - score は evaluateSubmission の結果と同じ値（npm test で確かめている）。
//   材料や依頼の値を変えたら、ここも直すこと
import { emptyDesign, addNode, addMember, getNode, presetDesign, PRESETS } from './model.js';
import { getMission, applyMissionRules } from './mission.js';

/**
 * nodes: 支点以外の節点 [x, y] ／ road・members: [つなぐ点, つなぐ点, 材料]
 * つなぐ点は nodes の番号か、支点の名前（L1・R1 は崖の上、L2・R2 は崖の中腹）
 * lead: ひとことで言うと ／ points: 工夫 ／ hint: こえるためのヒント
 */
const ANSWERS = {
  park: {
    score: 89,
    nodes: [[6, 0], [3, 5], [9, 5]],
    road: [['L1', 0, 'wood'], [0, 'R1', 'wood']],
    members: [[1, 2, 'wood'], ['L1', 1, 'wood'], [1, 0, 'wood'], [0, 2, 'wood'], [2, 'R1', 'wood']],
    lead: '背の高い三角形を2つならべた、部材7本の橋です。全部を天然木材で作っています。',
    points: [
      '軽自動車は軽いので、いちばん安い天然木材でも安全率は十分（6倍以上）です。',
      '四角形を作らず、三角形だけで形を保っています。',
    ],
    hint: '三角形の背が高いぶん、ななめの部材が長くなっています。高さを変えて、部材を短くできませんか？',
  },
  farm: {
    score: 89,
    nodes: [[8, 0], [4, 2], [12, 2]],
    road: [['L1', 0, 'glulam'], [0, 'R1', 'glulam']],
    members: [[1, 2, 'steel'], ['L1', 1, 'glulam'], [1, 0, 'glulam'], [0, 2, 'glulam'], [2, 'R1', 'glulam']],
    lead: '大きな三角形を2つならべ、部材を7本だけにした橋です。',
    points: [
      '雨が多い場所なので、天然木材より雨に強い集成材を選んで、30年の希望をこえました。',
      '上の長い部材（8 m）は押されて座屈しやすいので、ここだけ鉄にしました。',
    ],
    hint: '鉄の1本がコストを上げています。長い部材が「押される」のではなく「引っぱられる」形にできませんか？',
  },
  town: {
    score: 90,
    nodes: [[5, 0], [10, 0], [15, 0], [5, 2.5], [10, 2.5], [15, 2.5]],
    road: [['L1', 0, 'glulam'], [0, 1, 'glulam'], [1, 2, 'glulam'], [2, 'R1', 'glulam']],
    members: [[3, 4, 'steel'], [4, 5, 'steel'], [0, 3, 'glulam'], [1, 4, 'glulam'], [2, 5, 'glulam'], ['L1', 3, 'steel'], [5, 'R1', 'steel'], [3, 1, 'glulam'], [1, 5, 'glulam']],
    lead: 'プラットトラス。大きく押される所だけを鉄にしています。',
    points: [
      '上側の横の部材と両端の斜めの部材は強く押されるので、座屈に強い鉄にしました。',
      '残りは集成材にして、コストを予算の6割以下におさえています。',
    ],
    hint: '減点は耐用年数だけ。いちばん寿命の短い集成材で決まっています。部材を減らして、鉄を使えるだけの予算を作れませんか？',
  },
  logistics: {
    score: 90,
    nodes: [[5, 0], [10, 0], [15, 0], [5, -2], [10, -1.5], [15, -2]],
    road: [['L1', 0, 'glulam'], [0, 1, 'glulam'], [1, 2, 'glulam'], [2, 'R1', 'glulam']],
    members: [['L2', 3, 'steel'], [3, 4, 'steel'], [4, 5, 'steel'], [5, 'R2', 'steel'], [0, 3, 'glulam'], [1, 4, 'glulam'], [2, 5, 'glulam'], ['L1', 3, 'glulam'], [0, 4, 'glulam'], [4, 2, 'glulam'], [5, 'R1', 'glulam']],
    lead: '崖の中腹の支点を使った「アーチ橋」。道路の下から支えています。',
    points: [
      'アーチの部材は押される力を受け持ちます。ここだけ座屈に強い鉄にしました。',
      '引っぱられる斜めの部材と道路は、安い集成材で足りています。',
    ],
    hint: 'コストの配点が50点もある依頼です。もっと少ない部材で、道路を下から支えられませんか？',
  },
  quarry: {
    score: 88,
    nodes: [[6, 0], [12, 0], [18, 0], [3, 5], [9, 5], [15, 5], [21, 5]],
    road: [['L1', 0, 'steel'], [0, 1, 'steel'], [1, 2, 'steel'], [2, 'R1', 'steel']],
    members: [[3, 4, 'steel'], [4, 5, 'steel'], [5, 6, 'steel'], ['L1', 3, 'steel'], [3, 0, 'steel'], [0, 4, 'steel'], [4, 1, 'steel'], [1, 5, 'steel'], [5, 2, 'steel'], [2, 6, 'steel'], [6, 'R1', 'steel']],
    lead: '高さ5 mのワーレントラス。全部を鉄で作っています。',
    points: [
      '30 tのダンプに耐えて35年もたせるため、強くて長もちする鉄を選びました。',
      '背を高くすると、上下の部材にかかる力が小さくなります。',
    ],
    hint: '鉄は1 mごとに2万円。安全率には余裕があるので、部材の合計の長さを減らせませんか？',
  },
  resort: {
    score: 87,
    nodes: [[6.5, 0], [13.5, 0], [3.25, -2.5], [10, -2.5], [16.75, -2.5]],
    road: [['L1', 0, 'glulam'], [0, 1, 'glulam'], [1, 'R1', 'glulam']],
    members: [[2, 3, 'glulam'], [3, 4, 'glulam'], ['L1', 2, 'glulam'], [2, 0, 'glulam'], [0, 3, 'glulam'], [3, 1, 'glulam'], [1, 4, 'glulam'], [4, 'R1', 'glulam']],
    lead: '道路の下に三角形を並べた、上から見ても景色のよい木の橋です。',
    points: [
      'トラスを道路の下に置くと、下側の長い部材は引っぱられるだけになり、座屈しません。',
      '雨が多いので、全部を雨に強い集成材にしました。',
    ],
    hint: '木の橋では耐用年数の満点はとれません。安全率は6倍もあるので、コストを満点に近づけよう。',
  },
  heli: {
    score: 88,
    nodes: [[4, 0], [8, 0], [12, 0], [2, 2.5], [6, 2.5], [10, 2.5], [14, 2.5]],
    road: [['L1', 0, 'glulam'], [0, 1, 'glulam'], [1, 2, 'glulam'], [2, 'R1', 'glulam']],
    members: [[3, 4, 'glulam'], [4, 5, 'glulam'], [5, 6, 'glulam'], ['L1', 3, 'glulam'], [3, 0, 'cfrp'], [0, 4, 'cfrp'], [4, 1, 'cfrp'], [1, 5, 'cfrp'], [5, 2, 'cfrp'], [2, 6, 'cfrp'], [6, 'R1', 'glulam']],
    lead: 'ワーレントラス。集成材とカーボンを組み合わせています。',
    points: [
      '全部が集成材だと重すぎるので、力の小さい内側の斜めの部材6本を軽いカーボンに替えました。',
      '力の大きい上側と両端は、太くて座屈しにくい集成材のままです。',
    ],
    hint: 'カーボンはとても高い材料です。部材そのものを減らせば、カーボンを使わなくても軽くできるかもしれません。',
  },
  rush: {
    score: 86,
    nodes: [[6.5, 0], [13.5, 0], [3.25, 2], [10, 2], [16.75, 2]],
    road: [['L1', 0, 'glulam'], [0, 1, 'glulam'], [1, 'R1', 'glulam']],
    members: [[2, 3, 'steel'], [3, 4, 'steel'], ['L1', 2, 'glulam'], [2, 0, 'glulam'], [0, 3, 'glulam'], [3, 1, 'glulam'], [1, 4, 'glulam'], [4, 'R1', 'glulam']],
    lead: '三角形を大きくして、11本だけで作ったワーレントラスです。',
    points: [
      '強く押される上側の2本だけを鉄にして、座屈をふせいでいます。',
      '残りは集成材で、希望の25年を大きくこえました。',
    ],
    hint: '鉄の2本がコストを上げています。長い部材が「押される」のではなく「引っぱられる」形にできませんか？',
  },
  cliff: {
    score: 89,
    nodes: [[5, 0], [9.5, 0], [14.5, 0], [19, 0], [5, -2.5], [9.5, -2], [14.5, -2], [19, -2.5]],
    road: [['L1', 0, 'glulam'], [0, 1, 'steel'], [1, 2, 'steel'], [2, 3, 'steel'], [3, 'R1', 'glulam']],
    members: [['L2', 4, 'steel'], [4, 5, 'steel'], [5, 6, 'glulam'], [6, 7, 'steel'], [7, 'R2', 'steel'], [0, 4, 'glulam'], [1, 5, 'glulam'], [2, 6, 'glulam'], [3, 7, 'glulam'], ['L1', 4, 'steel'], [0, 5, 'glulam'], [5, 2, 'steel'], [6, 3, 'glulam'], [7, 'R1', 'steel'], ['L2', 0, 'steel'], ['R2', 3, 'steel']],
    lead: '中腹の支点だけで支えるアーチ橋です。',
    points: [
      '中腹の支点から、アーチと道路の両方へ部材をのばしました。支点に2本つなぐと、ぐらつきません。',
      '押される力の大きい部材は鉄、力の小さい部材は集成材に使い分けています。',
    ],
    hint: 'あと少しコストを下げられます。鉄の部材を、力のかかり方を見ながら減らせませんか？',
  },
  final: {
    score: 88,
    nodes: [[5.5, 0], [11, 0], [17, 0], [22.5, 0], [5.5, 4], [11, 6], [17, 6], [22.5, 4]],
    road: [['L1', 0, 'steel'], [0, 1, 'steel'], [1, 2, 'steel'], [2, 3, 'steel'], [3, 'R1', 'steel']],
    members: [[4, 5, 'steel'], [5, 6, 'steel'], [6, 7, 'steel'], [0, 4, 'steel'], [1, 5, 'steel'], [2, 6, 'steel'], [3, 7, 'steel'], ['L1', 4, 'steel'], [7, 'R1', 'steel'], [4, 1, 'steel'], [1, 6, 'steel'], [2, 7, 'steel']],
    lead: '中央を高くしたトラス。全部を鉄で作っています。',
    points: [
      '28 mの長い谷なので、中央の高さを6 mにして、上下の部材にかかる力を小さくしました。',
      '力の小さくなる端は低くして、部材の長さを減らしています。',
    ],
    hint: 'いちばん苦しいのは両端の斜めの部材です。長さや角度を変えて、安全率を2倍まで上げられませんか？',
  },
};

export function getAnswer(id) { return ANSWERS[id] || null; }

/** 回答例の設計データを組み立てる */
export function answerDesign(id) {
  const ans = ANSWERS[id], m = getMission(id);
  const d = applyMissionRules(emptyDesign(m.span), m);
  const ids = ans.nodes.map(([x, y]) => addNode(d, x, y));
  const at = k => (typeof k === 'number' ? ids[k] : k);
  for (const [a, b, mat] of ans.road) addMember(d, at(a), at(b), mat, true);
  for (const [a, b, mat] of ans.members) addMember(d, at(a), at(b), mat);
  d.name = '回答例';
  return d;
}

/** 回答例を見られるか（その依頼で★1以上をとったあと。先生モードならいつでも） */
export function answerUnlocked(progress, id, teacher = false) {
  return teacher || (progress?.[id]?.stars || 0) >= 1;
}
/** 回答例の点をこえたか（同じ点は、こえたことにしない） */
export function beatsAnswer(id, total) { return (total ?? 0) > ANSWERS[id].score; }

/** 部材の位置だけを取り出した文字列（描いた順番や、道路・材料のちがいは見ない） */
function shapeOf(d) {
  const at = id => { const n = getNode(d, id); return `${n.x.toFixed(1)},${n.y.toFixed(1)}`; };
  return d.members.map(m => [at(m.a), at(m.b)].sort().join('-')).sort().join(' ');
}
/** 構造サンプルと同じ形で、材料も1種類だけか（＝自分の工夫がまだ入っていない） */
export function isPlainSample(d) {
  if (!d.members.length || new Set(d.members.map(m => m.mat)).size > 1) return false;
  const shape = shapeOf(d);
  return PRESETS.some(p => shapeOf(presetDesign(p.id, d.span)) === shape);
}
/** 依頼の記録に「回答例ごえ」がついているか。この印を記録する前のデータは、点数だけで決める */
export function hasCrown(id, record) {
  return record ? record.crown ?? beatsAnswer(id, record.best) : false;
}

// 先生用コードは、公開しているソースに読める形で書かないよう、SHA-256 の値だけを置く。
// サーバーのないアプリなので「かんたんな目かくし」であり、回答例を本当に隠す力はない。
const TEACHER_HASH = '40fc6718a81fe76c5fb536e0c63d7dd95fc2f7f8a282cd1dbcd44c5b36c9d15a';
/** 先生用コードが合っているか（前後の空白、大文字・小文字、全角・半角のちがいは気にしない） */
export async function checkTeacherCode(input, hash = TEACHER_HASH) {
  const bytes = new TextEncoder().encode(String(input).normalize('NFKC').trim().toLowerCase());
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('') === hash;
}
