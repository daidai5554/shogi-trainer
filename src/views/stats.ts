import * as db from "../db";
import { onGameAnalyzed } from "../jobs";
import { HANG_CAUSE_JA } from "../hang";
import { PHASE_JA, computeStats, findWeaknesses, winPct, type Record3, type Stats } from "../stats";
import type { Hang, Phase, Problem } from "../types";
import { fmtSec, h, pct } from "../ui";
import { emptyState } from "./common";
import { conversionCard } from "./play";
import { calendarCard, growthCard, weeklyCard } from "./growth";

function recText(r: Record3): string {
  const w = winPct(r);
  return `${r.wins}勝${r.losses}敗` + (w != null ? `（${pct(w)}）` : "");
}

function bar(value: number, max: number, cls = ""): HTMLElement {
  const w = max > 0 ? Math.round((value / max) * 100) : 0;
  return h("div", { class: "hbar" }, h("div", { class: "hbar-fill " + cls, style: `width:${w}%` }));
}

/** タダ(駒のただ取られ・駒損)の回数と推移 */
function hangCard(s: Stats, problems: Problem[]): HTMLElement {
  const g = s.hang;
  const card = h("section", { class: "card" }, h("h2", {}, "タダ（駒のただ取られ）"));
  if (!g.games) {
    card.append(h("p", { class: "small muted" }, s.analyzedGames
      ? "これまでの対局を判定し直しています。アプリを開いたまま少し待つと表示されます。"
      : "対局の解析が終わると、駒をタダで取られた回数と推移を表示します。"));
    return card;
  }
  const blk = (b: { n: number; clean: number }) => `${b.clean}/${b.n}局（${pct(b.clean / b.n)}）`;
  const causes = (Object.keys(g.byCause) as Hang["cause"][]).filter((c) => g.byCause[c]).sort((a, b) => g.byCause[b] - g.byCause[a]);
  const nProb = problems.filter((p) => p.tags.includes("hang")).length;
  const up = g.recent && g.before ? g.recent.clean / g.recent.n - g.before.clean / g.before.n : 0;
  card.append(
    h("div", { class: "kv" }, h("span", {}, `直近${g.recent!.n}局でタダなしの対局`), h("b", { class: up > 0 ? "good" : up < 0 ? "bad" : "" }, blk(g.recent!))),
    g.before ? h("div", { class: "kv" }, h("span", {}, `その前の${g.before.n}局`), h("span", {}, blk(g.before))) : "",
    h("div", { class: "kv" }, h("span", {}, "タダの回数"), h("span", {}, `${g.count}回（${g.games}局のうち${g.gamesWithHang}局）`)),
    g.lost ? h("div", { class: "kv" }, h("span", {}, "負けた対局のうちタダがあった"), h("span", {}, `${g.lostWithHang}/${g.lost}局`)) : "",
    g.count ? h("div", { class: "kv" }, h("span", {}, "2秒以内に指したタダ"), h("span", {}, `${g.fast}/${g.count}回`)) : "",
    ...(causes.length ? [h("div", { class: "small muted", style: "margin-top:8px" }, "原因")] : []),
    ...causes.map((c) => h("div", { class: "bar-row" },
      h("span", { class: "bar-label wide" }, HANG_CAUSE_JA[c]),
      bar(g.byCause[c], g.byCause[causes[0]], "end"),
      h("span", { class: "bar-value" }, `${g.byCause[c]}回`))),
    nProb ? h("a", { class: "btn small", href: "#/train?tag=hang", style: "margin-top:8px" }, `タダの問題を練習（${nProb}問）`) : "",
    h("p", { class: "small muted" }, "悪手・疑問手のうち、相手の最善の応手で香1枚ぶん以上の駒を損した手を数えています。駒を取り合う交換は含みません。「タダなしの対局」が増えていけば上達しています。"),
  );
  return card;
}

/** 勝負どころ: 手数ごとの悪手の割合・60手目の形勢・勝勢からの勝ち切り */
function turningCard(s: Stats): HTMLElement | "" {
  const t = s.turning;
  const total = t.bands.reduce((a, b) => a + b.moves, 0);
  if (!total) return "";
  const rate = (b: { moves: number; bad: number }) => (b.moves ? b.bad / b.moves : 0);
  const maxRate = Math.max(...t.bands.map(rate), 0.01);
  const rec = (r: { wins: number; losses: number }) => (r.wins + r.losses ? `${r.wins}勝${r.losses}敗（${pct(r.wins / (r.wins + r.losses))}）` : "-");
  const n60 = t.at60.ahead.wins + t.at60.ahead.losses + t.at60.even.wins + t.at60.even.losses + t.at60.behind.wins + t.at60.behind.losses;
  const blk = (b: { n: number; hit: number }) => `${b.hit}/${b.n}局`;
  // 不利な対局は少ないほど良い・勝ち切りは多いほど良い
  const trend = (r: { n: number; hit: number } | null, b: { n: number; hit: number } | null, lowerIsBetter: boolean) => {
    if (!r || !b) return "";
    const d = r.hit / r.n - b.hit / b.n;
    return d === 0 ? "" : (d < 0) === lowerIsBetter ? "good" : "bad";
  };
  const nConv = t.conv.wins + t.conv.losses;
  return h("section", { class: "card" },
    h("h2", {}, "勝負どころ"),
    h("div", { class: "small muted" }, "手数ごとの、自分の手に占める悪手・疑問手の割合"),
    ...t.bands.filter((b) => b.moves).map((b) => h("div", { class: "bar-row" },
      h("span", { class: "bar-label band" }, b.label),
      bar(rate(b), maxRate, rate(b) >= 0.12 ? "end" : ""),
      h("span", { class: "bar-value" }, pct(rate(b))))),
    ...(n60 ? [
      h("div", { class: "small muted", style: "margin-top:10px" }, "60手目の形勢と、その対局の成績"),
      h("div", { class: "kv" }, h("span", {}, "有利（勝率60%以上）"), h("span", {}, rec(t.at60.ahead))),
      h("div", { class: "kv" }, h("span", {}, "互角"), h("span", {}, rec(t.at60.even))),
      h("div", { class: "kv" }, h("span", {}, "不利（勝率40%以下）"), h("b", {}, rec(t.at60.behind))),
      t.drop40to60 != null ? h("div", { class: "kv" }, h("span", {}, "40手目→60手目の勝率の変化（平均）"),
        h("b", { class: t.drop40to60 < 0 ? "bad" : "good" }, `${t.drop40to60 < 0 ? "−" : "+"}${Math.round(Math.abs(t.drop40to60) * 100)}%`)) : "",
      t.behindRecent ? h("div", { class: "kv" }, h("span", {}, `60手目で不利だった対局（直近${t.behindRecent.n}局）`),
        h("b", { class: trend(t.behindRecent, t.behindBefore, true) }, blk(t.behindRecent))) : "",
      t.behindBefore ? h("div", { class: "kv" }, h("span", {}, `その前の${t.behindBefore.n}局`), h("span", {}, blk(t.behindBefore))) : "",
    ] : []),
    ...(nConv ? [
      h("div", { class: "small muted", style: "margin-top:10px" }, "一度でも勝勢（勝率85%以上）になった対局"),
      h("div", { class: "kv" }, h("span", {}, "成績"), h("b", {}, rec(t.conv))),
      t.convRecent ? h("div", { class: "kv" }, h("span", {}, `勝ち切れた対局（直近${t.convRecent.n}局）`),
        h("b", { class: trend(t.convRecent, t.convBefore, false) }, blk(t.convRecent))) : "",
      t.convBefore ? h("div", { class: "kv" }, h("span", {}, `その前の${t.convBefore.n}局`), h("span", {}, blk(t.convBefore))) : "",
    ] : []),
    h("p", { class: "small muted" }, "「60手目で不利だった対局」が減り、「勝ち切れた対局」が増えていけば上達しています。逆転された局面は、下の「勝ち切り練習」で指し直せます。"),
  );
}

/** 切れ負けの時間配分: 40手目・80手目の残り時間を目安と比べる */
function timeCard(s: Stats): HTMLElement | "" {
  const t = s.time;
  if (!t) return "";
  const rec = (r: { wins: number; losses: number }) => (r.wins + r.losses ? `${r.wins}勝${r.losses}敗（${pct(r.wins / (r.wins + r.losses))}）` : "-");
  return h("section", { class: "card" },
    h("h2", {}, "時間配分"),
    h("p", { class: "small muted" }, `${Math.round(t.limitMs / 60_000)}分切れ負け・直近${t.games}局`),
    ...t.at.filter((a) => a.n).map((a) => h("div", { class: "kv" },
      h("span", {}, `${a.ply}手目の残り`, h("span", { class: "muted" }, `（目安 ${fmtSec(a.targetMs)}以上）`)),
      h("span", {}, h("b", { class: a.avgMs >= a.targetMs ? "good" : "bad" }, `平均 ${fmtSec(a.avgMs)}`), `・目安どおり ${a.ok}/${a.n}局`))),
    h("div", { class: "kv" }, h("span", {}, "80手目で目安以上だった対局"), h("span", {}, rec(t.enough))),
    h("div", { class: "kv" }, h("span", {}, "80手目で目安を下回った対局"), h("span", {}, rec(t.short))),
    h("div", { class: "kv" }, h("span", {}, "時間切れ負け"), h("span", {}, `${t.timeouts}局`)),
    t.lost ? h("div", { class: "kv" }, h("span", {}, "持ち時間の3割以上を残して負けた対局"), h("span", {}, `${t.lostWithTime}/${t.lost}局`)) : "",
    ...(s.think.some((x) => x.moves) ? [
      h("div", { class: "small muted", style: "margin-top:10px" }, "41手目以降の、考えた時間ごとの悪手・疑問手の割合"),
      ...s.think.filter((x) => x.moves).map((x) => h("div", { class: "kv" }, h("span", {}, x.label), h("span", {}, `${pct(x.bad / x.moves)}（${x.bad}/${x.moves}手）`))),
    ] : []),
    h("p", { class: "small muted" }, "長く考えた手ほど悪手が多いときは、時間ではなく「何を確認するか」が課題です。1局ごとの時間の使い方は、対局画面の「時間の使い方」で見られます。"),
  );
}

export async function statsView(root: HTMLElement) {
  await draw(root);
  // 解析や判定のし直しが終わるたびに、表示を更新する(スクロール位置はそのまま)
  return onGameAnalyzed(() => {
    const y = window.scrollY;
    void draw(root).then(() => window.scrollTo(0, y));
  });
}

async function draw(root: HTMLElement) {
  // 先にすべて読み込んでから一度に描き直す(更新が重なっても表示が二重にならないように)
  const [games, problems, activity] = await Promise.all([db.allGames(), db.allProblems(), db.getActivity()]);
  root.replaceChildren(h("h1", {}, "分析"));
  root.append(h("a", { class: "card guide-link", href: "#/skill" }, h("b", {}, "📈 実力の測定"), h("span", { class: "small muted" }, " 正確さ・推定段級・戦型ごとの実力と推移 →")));
  if (!games.length) {
    root.append(emptyState("対局を取り込むと、ここに成績と弱点が表示されます。", h("a", { class: "btn primary", href: "#/import" }, "棋譜を取り込む")));
    return;
  }
  const s = computeStats(games, problems);
  const weak = findWeaknesses(s);
  const phases: Phase[] = ["opening", "middle", "end"];
  const maxPhase = Math.max(...phases.map((p) => s.mistakesByPhase[p]), 0.01);
  const unknown = games.filter((g) => g.result === "unknown").length;

  root.append(
    h("section", { class: "card" },
      h("h2", {}, "成績"),
      h("div", { class: "kv" }, h("span", {}, "全体"), h("b", {}, recText(s.total))),
      ...Object.entries(s.bySource).map(([k, r]) => h("div", { class: "kv" }, h("span", {}, k === "wars" ? "将棋ウォーズ" : k === "quest" ? "将棋クエスト" : "その他"), h("span", {}, recText(r)))),
      h("div", { class: "kv" }, h("span", {}, "先手"), h("span", {}, recText(s.bySide.black))),
      h("div", { class: "kv" }, h("span", {}, "後手"), h("span", {}, recText(s.bySide.white))),
      unknown ? h("p", { class: "small muted" }, `勝敗が不明な対局が${unknown}局あります（対局画面で設定できます）`) : "",
    ),
    h("section", { class: "card" },
      h("h2", {}, "弱点と対策"),
      weak.length
        ? h("div", {}, ...weak.map((w) => h("div", { class: "weak" },
          h("div", { class: "weak-title" }, w.title),
          h("div", { class: "small muted" }, w.detail),
          h("div", { class: "small" }, w.advice),
          w.train ? h("a", { class: "btn small", href: `#/train?${w.train}` }, "この弱点を練習") : "")))
        : h("p", { class: "small muted" }, s.analyzedGames < 3 ? "解析済みの対局が増えると、弱点がはっきり見えてきます（目安: 5局以上）。" : "目立った弱点はありません。この調子で続けましょう。"),
    ),
    turningCard(s),
    hangCard(s, problems),
    timeCard(s),
    weeklyCard(games, activity),
    growthCard(games),
    calendarCard(activity),
    conversionCard(games),
    h("section", { class: "card" },
      h("h2", {}, "戦型別の成績"),
      h("table", { class: "table" },
        h("thead", {}, h("tr", {}, h("th", {}, "戦型"), h("th", {}, "成績"), h("th", {}, "悪手/局"))),
        h("tbody", {}, ...s.byLabel.map((l) => h("tr", {},
          h("td", {}, h("a", { href: `#/train?opening=${encodeURIComponent(l.label)}` }, l.label)),
          h("td", {}, recText(l.rec)),
          h("td", {}, l.label === "未解析" ? "-" : l.mistakesPerGame.toFixed(1))))),
      ),
      h("p", { class: "small muted" }, "戦型名をタップすると、その戦型の問題だけを練習できます。"),
    ),
    h("section", { class: "card" },
      h("h2", {}, "どこで悪手を指しているか"),
      h("p", { class: "small muted" }, `解析済み${s.analyzedGames}局・1局あたりの悪手＋疑問手の数`),
      ...phases.map((p) => h("div", { class: "bar-row" },
        h("span", { class: "bar-label" }, PHASE_JA[p]),
        bar(s.mistakesByPhase[p], maxPhase, p),
        h("span", { class: "bar-value" }, s.mistakesByPhase[p].toFixed(1)))),
    ),
    h("section", { class: "card" },
      h("h2", {}, "時間の使い方と終盤"),
      h("div", { class: "kv" }, h("span", {}, "2秒以内に指した悪手・疑問手"), h("span", {}, s.myMistakes ? `${s.fastMistakes}/${s.myMistakes}（${pct(s.fastMistakes / s.myMistakes)}）` : "-")),
      h("div", { class: "kv" }, h("span", {}, "残り1分未満での悪手・疑問手"), h("span", {}, s.timeTroubleMoves ? `${s.timeTroubleMistakes}/${s.timeTroubleMoves}手` : "-")),
      h("div", { class: "kv" }, h("span", {}, "詰みの見逃し"), h("span", {}, `${s.missedMates}回`)),
      h("div", { class: "kv" }, h("span", {}, "頓死"), h("span", {}, `${s.allowedMates}回`)),
    ),
    h("section", { class: "card" },
      h("h2", {}, "練習の記録"),
      h("div", { class: "kv" }, h("span", {}, "問題数"), h("span", {}, `${s.problems}問`)),
      h("div", { class: "kv" }, h("span", {}, "習得済み"), h("span", {}, `${s.mastered}問`)),
      h("div", { class: "kv" }, h("span", {}, "今日の復習"), h("span", {}, `${s.due}問`)),
      h("div", { class: "kv" }, h("span", {}, "直近50回の正答率"), h("span", {}, s.accuracy != null ? pct(s.accuracy) : "-")),
    ),
  );
}
