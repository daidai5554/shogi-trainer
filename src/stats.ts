// 成績と弱点の集計。
import { HANG_CAUSE_JA } from "./hang";
import { isMastered } from "./srs";
import { timeSummary, type TimeSummary } from "./timeuse";
import { turningSummary, type TurningSummary } from "./turning";
import type { Game, Hang, Phase, Problem } from "./types";
import { fmtSec } from "./ui";

export interface Record3 { games: number; wins: number; losses: number }

export interface Stats {
  total: Record3;
  bySource: { [k: string]: Record3 };
  bySide: { black: Record3; white: Record3 };
  byLabel: { label: string; rec: Record3; mistakesPerGame: number }[];
  analyzedGames: number;
  mistakesByPhase: { [p in Phase]: number }; // 1局あたり(自分の悪手+疑問手)
  myMistakes: number;
  fastMistakes: number; // 2秒以内に指した悪手・疑問手
  timeTroubleMistakes: number; // 残り60秒未満での悪手・疑問手
  timeTroubleMoves: number;
  missedMates: number;
  allowedMates: number;
  avgLossByPhase: { [p in Phase]: number };
  problems: number;
  mastered: number;
  due: number;
  accuracy: number | null; // 直近の正答率
  hang: HangSummary;
  time: TimeSummary | null;
  turning: TurningSummary;
  /** 駒がぶつかってから(41手目以降)の、考慮時間ごとの悪手・疑問手の割合 */
  think: { label: string; moves: number; bad: number }[];
}

/** タダ(駒のただ取られ・駒損)の集計。判定済みの対局だけを数える */
export interface HangSummary {
  games: number; // 判定済みの対局
  count: number; // タダの回数
  gamesWithHang: number;
  fast: number; // 2秒以内に指したタダ
  byCause: { [c in Hang["cause"]]: number };
  lost: number; // 負けた対局
  lostWithHang: number; // そのうちタダがあった対局
  /** 新しい順の10局ごと: タダが無かった対局の数 */
  recent: { n: number; clean: number } | null;
  before: { n: number; clean: number } | null;
}

/** その対局での自分のタダの回数(未判定なら null) */
export function hangCount(g: Game): number | null {
  if (!g.verdicts?.length || g.verdicts.every((v) => v.hang === undefined)) return null;
  return g.verdicts.filter((v) => v.side === g.mySide && v.hang && !v.hang.repeat).length;
}

export function hangSummary(games: Game[]): HangSummary {
  const s: HangSummary = {
    games: 0, count: 0, gamesWithHang: 0, fast: 0, byCause: { moved: 0, ignored: 0, exposed: 0, tactic: 0 },
    lost: 0, lostWithHang: 0, recent: null, before: null,
  };
  const judged = games.filter((g) => hangCount(g) != null).sort((a, b) => b.playedAt - a.playedAt);
  for (const g of judged) {
    const mine = g.verdicts!.filter((v) => v.side === g.mySide && v.hang && !v.hang.repeat);
    s.games++;
    s.count += mine.length;
    if (mine.length) s.gamesWithHang++;
    if (g.result === "lose") { s.lost++; if (mine.length) s.lostWithHang++; }
    for (const v of mine) {
      s.byCause[v.hang!.cause]++;
      if (v.elapsedMs <= 2000) s.fast++;
    }
  }
  const block = (gs: Game[]) => (gs.length ? { n: gs.length, clean: gs.filter((g) => hangCount(g) === 0).length } : null);
  s.recent = block(judged.slice(0, 10));
  s.before = block(judged.slice(10, 20));
  return s;
}

function rec(): Record3 { return { games: 0, wins: 0, losses: 0 }; }
function add(r: Record3, g: Game) {
  if (g.result === "unknown") return;
  r.games++;
  if (g.result === "win") r.wins++;
  if (g.result === "lose") r.losses++;
}
export function winPct(r: Record3): number | null {
  const d = r.wins + r.losses;
  return d ? r.wins / d : null;
}

export function computeStats(games: Game[], problems: Problem[], now = Date.now()): Stats {
  const s: Stats = {
    total: rec(), bySource: {}, bySide: { black: rec(), white: rec() }, byLabel: [],
    analyzedGames: 0, mistakesByPhase: { opening: 0, middle: 0, end: 0 }, myMistakes: 0,
    fastMistakes: 0, timeTroubleMistakes: 0, timeTroubleMoves: 0, missedMates: 0, allowedMates: 0,
    avgLossByPhase: { opening: 0, middle: 0, end: 0 },
    problems: problems.length, mastered: problems.filter(isMastered).length,
    due: problems.filter((p) => p.due <= now).length, accuracy: null,
    hang: hangSummary(games), time: timeSummary(games), turning: turningSummary(games),
    think: [{ label: "5秒以内", moves: 0, bad: 0 }, { label: "6〜15秒", moves: 0, bad: 0 }, { label: "16秒以上", moves: 0, bad: 0 }],
  };
  const labels = new Map<string, { rec: Record3; mistakes: number; analyzed: number }>();
  const lossSum = { opening: 0, middle: 0, end: 0 };
  const lossN = { opening: 0, middle: 0, end: 0 };

  for (const g of games) {
    add(s.total, g);
    add((s.bySource[g.source] ??= rec()), g);
    add(s.bySide[g.mySide], g);
    const label = g.strategy?.label ?? "未解析";
    const L = labels.get(label) ?? { rec: rec(), mistakes: 0, analyzed: 0 };
    add(L.rec, g);
    labels.set(label, L);
    if (!g.verdicts) continue;
    s.analyzedGames++;
    L.analyzed++;
    for (const v of g.verdicts) {
      if (v.side !== g.mySide) continue;
      lossSum[v.phase] += v.lossWin;
      lossN[v.phase]++;
      const bad = v.kind === "blunder" || v.kind === "mistake";
      if (v.ply > 40 && g.timeLimitMs != null) {
        const t = s.think[v.elapsedMs <= 5000 ? 0 : v.elapsedMs <= 15_000 ? 1 : 2];
        t.moves++;
        if (bad) t.bad++;
      }
      if (v.remainingMs != null && v.remainingMs < 60_000) s.timeTroubleMoves++;
      if (v.missedMate) s.missedMates++;
      if (v.allowedMate) s.allowedMates++;
      if (!bad) continue;
      s.myMistakes++;
      L.mistakes++;
      s.mistakesByPhase[v.phase]++;
      if (v.elapsedMs <= 2000) s.fastMistakes++;
      if (v.remainingMs != null && v.remainingMs < 60_000) s.timeTroubleMistakes++;
    }
  }
  if (s.analyzedGames) {
    for (const p of ["opening", "middle", "end"] as Phase[]) s.mistakesByPhase[p] /= s.analyzedGames;
  }
  for (const p of ["opening", "middle", "end"] as Phase[]) s.avgLossByPhase[p] = lossN[p] ? lossSum[p] / lossN[p] : 0;
  s.byLabel = [...labels.entries()]
    .map(([label, v]) => ({ label, rec: v.rec, mistakesPerGame: v.analyzed ? v.mistakes / v.analyzed : 0 }))
    .sort((a, b) => b.rec.games - a.rec.games);

  const recent = problems.flatMap((p) => p.history).sort((a, b) => b.at - a.at).slice(0, 50);
  if (recent.length) s.accuracy = recent.filter((x) => x.ok).length / recent.length;
  return s;
}

export interface Weakness {
  title: string;
  detail: string;
  advice: string;
  train?: string; // 練習画面のクエリ
  severity: number;
}

const PHASE_JA: { [p in Phase]: string } = { opening: "序盤", middle: "中盤", end: "終盤" };
export { PHASE_JA };

/** 今日のトレーニングで重点を置く局面(一番の弱点から決める) */
export function currentFocus(games: Game[], problems: Problem[]): Phase | null {
  const w = findWeaknesses(computeStats(games, problems))[0];
  if (!w?.train) return null;
  const m = w.train.match(/^phase=(opening|middle|end)$/);
  if (m) return m[1] as Phase;
  if (w.train === "tag=missedMate" || w.train === "tag=allowedMate") return "end";
  return null;
}

/** 集計から弱点を見つけて、重い順に並べる。 */
export function findWeaknesses(s: Stats): Weakness[] {
  const out: Weakness[] = [];
  const overall = winPct(s.total);

  // 戦型別
  for (const l of s.byLabel) {
    const w = winPct(l.rec);
    if (l.label === "未解析" || w == null || l.rec.wins + l.rec.losses < 2) continue;
    if (overall != null && w < overall - 0.1) {
      out.push({
        title: `${l.label}の勝率が低い`,
        detail: `${l.rec.wins}勝${l.rec.losses}敗（勝率${Math.round(w * 100)}%、全体は${Math.round(overall * 100)}%）`,
        advice: "この戦型の対局から作った問題を重点的に解き、負けた対局を棋譜画面で見直しましょう。",
        train: `opening=${encodeURIComponent(l.label)}`,
        // 局数が少ない戦型は、たまたまの連敗かもしれないので軽く扱う(8局で満額)
        severity: (overall - w) * 10 * Math.min(1, l.rec.games / 8) + 1,
      });
    }
  }

  if (s.analyzedGames >= 1) {
    // 局面別
    const phases = (["opening", "middle", "end"] as Phase[]).sort((a, b) => s.mistakesByPhase[b] - s.mistakesByPhase[a]);
    const worst = phases[0];
    if (s.mistakesByPhase[worst] >= 0.5) {
      const advice = {
        opening: "角交換四間飛車の定跡手順と、仕掛けられたときの受け方を確認しましょう。序盤の問題を繰り返すのが近道です。",
        middle: "駒がぶつかったら「相手の一番の狙い」を1つ言葉にしてから指す習慣を。中盤の問題で、候補手を2つ比べる練習をしましょう。",
        end: "終盤は速度計算が鍵です。「詰めろ」「必至」「王手」のどれを掛けるか、相手玉と自玉の手数を数えてから指しましょう。",
      }[worst];
      out.push({
        title: `${PHASE_JA[worst]}の悪手が多い`,
        detail: `1局あたり 序盤${s.mistakesByPhase.opening.toFixed(1)}・中盤${s.mistakesByPhase.middle.toFixed(1)}・終盤${s.mistakesByPhase.end.toFixed(1)} 回`,
        advice,
        train: `phase=${worst}`,
        severity: s.mistakesByPhase[worst] * 1.5,
      });
    }
    // タダ(駒損)
    const hg = s.hang;
    if (hg.games >= 3 && hg.count / hg.games >= 0.4) {
      const top = (Object.keys(hg.byCause) as Hang["cause"][]).sort((a, b) => hg.byCause[b] - hg.byCause[a])[0];
      const advice = {
        ignored: "指す前に「相手の直前の手は何を狙っているか」を1回だけ確認しましょう。2秒で足ります。",
        moved: "動かす先・打つ場所に、相手の駒（特に角・飛・香・桂の遠い利き）が利いていないかを見てから指しましょう。",
        exposed: "動かす駒が、ほかの駒を守っていないか・大駒の通り道をふさいでいないかを確認しましょう。",
        tactic: "指す手を決めたら、指す前に「この手のあと、相手の一番厳しい手は何か（王手・駒取り・両取り）」を1回確かめましょう。",
      }[top];
      out.push({
        title: "駒をタダで取られることが多い",
        detail: `${hg.games}局で${hg.count}回（${hg.gamesWithHang}局）・一番多い原因: ${HANG_CAUSE_JA[top]}`,
        advice,
        train: "tag=hang",
        severity: (hg.count / hg.games) * 4 + 1,
      });
    }
    // 勝負どころ: 60手目で不利になっている・勝勢から逆転されている
    const tn = s.turning;
    const n60 = (["ahead", "even", "behind"] as const).reduce((a, k) => a + tn.at60[k].wins + tn.at60[k].losses, 0);
    const b60 = tn.at60.behind.wins + tn.at60.behind.losses;
    if (n60 >= 6 && b60 / n60 >= 0.4) {
      out.push({
        title: "41〜60手目で形勢を崩している",
        detail: `60手目で不利だった対局が${n60}局中${b60}局（その対局は${tn.at60.behind.wins}勝${tn.at60.behind.losses}敗）`
          + (tn.drop40to60 != null && tn.drop40to60 < 0 ? `・40→60手目で勝率が平均${Math.round(-tn.drop40to60 * 100)}%低下` : ""),
        advice: "駒がぶつかった直後が勝負どころです。指す前に「この手のあと、相手の一番厳しい手は何か（王手・駒取り・両取り）」を確かめましょう。中盤の問題とタダの問題が効きます。",
        train: "phase=middle",
        severity: 3 + (b60 / n60) * 2,
      });
    }
    const nConv = tn.conv.wins + tn.conv.losses;
    if (nConv >= 5 && tn.conv.wins / nConv < 0.8) {
      out.push({
        title: "勝勢からの逆転負けが多い",
        detail: `勝率85%以上になった${nConv}局で${tn.conv.wins}勝${tn.conv.losses}敗`,
        advice: "勝勢になったら攻め急がず、相手の狙いを消す手を優先しましょう。分析タブの「勝ち切り練習」で、逆転された局面をAIと指し直せます。",
        severity: 3,
      });
    }
    // 時間配分(切れ負け)
    const tm = s.time;
    if (tm) {
      const [a40, a80] = tm.at;
      if (a40.n >= 3 && a40.ok / a40.n < 0.5) {
        out.push({
          title: "序盤で時間を使いすぎ",
          detail: `40手目の残りが目安（${fmtSec(a40.targetMs)}）以上だったのは${a40.n}局中${a40.ok}局・平均 ${fmtSec(a40.avgMs)}`,
          advice: "定跡の手順ドリルで序盤の手を覚え、40手目までは考えずに指せるようにしましょう。",
          severity: 2.5 * (1 - a40.ok / a40.n),
        });
      } else if (a80.n >= 3 && a80.ok / a80.n < 0.5) {
        out.push({
          title: "中盤で時間を使いすぎ",
          detail: `80手目の残りが目安（${fmtSec(a80.targetMs)}）以上だったのは${a80.n}局中${a80.ok}局・平均 ${fmtSec(a80.avgMs)}`,
          advice: "候補手を2つに絞って比べたら指す、と決めましょう。終盤に読む時間を残すのが目安です。",
          severity: 2.5 * (1 - a80.ok / a80.n),
        });
      } else if (tm.lost >= 3 && tm.lostWithTime / tm.lost >= 0.4) {
        out.push({
          title: "時間を残して負けている",
          detail: `負けた${tm.lost}局のうち${tm.lostWithTime}局で、持ち時間の3割以上を残して終局`,
          advice: "時間は足りています。課題は速さではなく確認の中身です。指す前に「この手のあと、相手の一番厳しい手は何か（王手・駒取り・両取り）」を確かめましょう。",
          severity: 1.5,
        });
      }
    }
    // ノータイム悪手
    if (s.myMistakes >= 3 && s.fastMistakes / s.myMistakes >= 0.35) {
      out.push({
        title: "ノータイムの悪手が多い",
        detail: `悪手・疑問手${s.myMistakes}回のうち${s.fastMistakes}回が2秒以内`,
        advice: "駒を取られる・王手される手の後は、1〜2秒でいいので「相手の狙いは？」と確認してから指しましょう。",
        severity: (s.fastMistakes / s.myMistakes) * 3,
      });
    }
    // 時間切迫
    if (s.timeTroubleMoves >= 10 && s.timeTroubleMistakes / s.timeTroubleMoves >= 0.15) {
      out.push({
        title: "残り1分を切ると崩れやすい",
        detail: `残り60秒未満の${s.timeTroubleMoves}手のうち${s.timeTroubleMistakes}手が悪手・疑問手`,
        advice: "序盤の定跡部分は速く指して時間を残しましょう。切れ負けでは、終盤に2分以上残すのが目安です。",
        severity: (s.timeTroubleMistakes / s.timeTroubleMoves) * 6,
      });
    }
    if (s.missedMates > 0) {
      out.push({
        title: "詰みの見逃しがある",
        detail: `${s.analyzedGames}局で${s.missedMates}回`,
        advice: "毎日3〜7手詰めを解きましょう。王手を掛ける前に、捨て駒から入る詰み筋を1度探す習慣が効きます。",
        train: "tag=missedMate",
        severity: (s.missedMates / s.analyzedGames) * 4,
      });
    }
    if (s.allowedMates > 0) {
      out.push({
        title: "頓死（勝負になっていた局面から詰まされる）がある",
        detail: `${s.analyzedGames}局で${s.allowedMates}回`,
        advice: "王手を受けるときは「逃げる・合駒・取る」の全てを比べ、玉の逃げ道を広げる方向を優先しましょう。",
        train: "tag=allowedMate",
        severity: (s.allowedMates / s.analyzedGames) * 5,
      });
    }
  }
  return out.sort((a, b) => b.severity - a.severity);
}
