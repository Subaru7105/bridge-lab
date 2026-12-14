// 「本物の橋では？」：依頼を提出したあと、採点画面に1つだけ出す短い話。UI や描画には依存しない。
// - 問い（ask）→ 本物の話（fact）→ 次に試すこと（next）の3つ。生徒が読み切れるよう、合わせて150字までにする
// - 本物の話は、資料で確かめたものだけを書き、出典（source）を残す（画面には出さない）
// - 次に試すことは、アプリで試して、そのとおりになることを確かめてから書く（tests/solver.test.mjs）
// - まずは基本の依頼（Lv1〜5）だけに置き、授業での反応を見てから広げるか決める
export const STORIES = {
  park: {
    ask: '橋には、なぜ三角形が多いの？',
    fact: '三角形を組み合わせた橋を「トラス橋」といい、鉄道の橋などで使われています。三角形は、力がかかっても形がくずれにくいからです。',
    next: 'ななめの部材を1本消すと、橋はどうなるかな？ 予想してから走らせてみよう。',
    source: 'https://www.cbr.mlit.go.jp/shizukoku/maintenance/data/h29-roukyutaisaku-kids-3.pdf',
  },
  farm: {
    ask: '木の橋を、雨から守るには？',
    fact: '木は、ぬれたままだとくさりやすくなります。そこで、雨や雪から守るために屋根をつけた木の橋があります。',
    next: '力の小さい部材を1本だけ天然木材に替えて、もう一度提出しよう。橋全体の耐用年数はどう変わるかな？',
    source: 'https://www.str.ce.akita-u.ac.jp/kouzou/pdf/so16ya.pdf',
  },
  town: {
    ask: '安全な橋は、作ったら終わり？',
    fact: '日本の道路の橋は、5年に1回の点検が基本です。人が近づいて目で見て、傷んだ所がないかを調べます。',
    next: 'あなたが点検する人なら、この橋のどこを最初に見る？ 走らせたあとの色を見て、理由も考えよう。',
    source: 'https://www.ktr.mlit.go.jp/road/shihon/road_shihon00000060.html',
  },
  logistics: {
    ask: '引っぱりに弱いコンクリートが、なぜ橋に使えるの？',
    fact: '中に鉄筋を入れて、引っぱる力を鉄に受け持たせているからです。',
    next: '走らせたあと「引っぱり・押し」の色にして、いちばん太いオレンジの1本をコンクリートに。青の1本だとどうなる？',
    source: 'https://www.cbr.mlit.go.jp/chubumc/data/glossary/pdf/glossary.pdf',
  },
  quarry: {
    ask: 'どんなに重い車でも、橋を通っていいの？',
    fact: '日本では、橋や道路を守るため、車の重さは荷物もふくめて原則20トンまで（道路によっては25トンまで）。こえる車には許可が必要です。',
    next: 'フリー設計で木の橋を作り、「⚙ 詳細設定」で車を重くしていこう。何トンで壊れるか、先に予想してね。',
    source: 'https://www.ktr.mlit.go.jp/road/sinsei/road_sinsei00000007.html', // 25トンまでの道路は同じサイトの road_sinsei00000023.html
  },
};

export function getStory(id) { return STORIES[id] || null; }
