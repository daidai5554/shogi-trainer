// 勝負どころの集計: 手数ごとの悪手の割合・60手目の形勢・勝勢からの勝ち切り。
// 「どの時期に形勢を崩しているか」を、解析済みの対局から数える。
import { winRate } from "./score";
import type { Game } from "./types";

export interface Rec2 { wins: number; losses: number }
export interface Block { n: number; hit: number }

export interface TurningSummary {
  /** 手数帯ごとの、自分の手の数と悪手・疑問手の数 */
  bands: { label: string; moves: number; bad: number }[];
  /** 60手目の形勢ごとの成績(60手以上続いた、勝敗のわかる対局) */
  at60: { ahead: Rec2; even: Rec2; behind: Rec2 };
  /** 60手目で不利だった対局の数(新しい順の10局ごと) */
  behindRecent: Block | null;
  behindBefore: Block | null;
  /** 40手目→60手目の自分の勝率の変化(平均)。対局が無ければ null */
  drop40to60: number | null;
  /** 一度でも勝勢(勝率85%以上)になった対局の成績と、勝ち切れた数(新しい順の10局ごと) */
  conv: Rec2;
  convRecent: Block | null;
  convBefore: Block | null;
}

export const AHEAD = 0.6;
export const BEHIND = 0.4;
/** 勝勢とみなす勝率 */
export const WINNING = 0.85;

/** i手目を指した後の局面での、自分の勝率(解析が無ければ null) */
export function myWinRateAt(g: Game, i: number): number | null {
  const s = g.analysis[i]?.lines[0]?.score;
  if (!s) return null;
  const first = g.verdicts?.find((v) => v.ply === 1)?.side ?? "black";
  const toMove = i % 2 === 0 ? first : first === "black" ? "white" : "black";
  const w = winRate(s);
  return toMove === g.mySide ? w : 1 - w;
}

const BANDS: { label: string; to: number }[] = [
  { label: "〜40手", to: 40 }, { label: "41〜60手", to: 60 }, { label: "61〜80手", to: 80 }, { label: "81手〜", to: Infinity },
];

export function turningSummary(games: Game[]): TurningSummary {
  const s: TurningSummary = {
    bands: BANDS.map((b) => ({ label: b.label, moves: 0, bad: 0 })),
    at60: { ahead: { wins: 0, losses: 0 }, even: { wins: 0, losses: 0 }, behind: { wins: 0, losses: 0 } },
    behindRecent: null, behindBefore: null, drop40to60: null,
    conv: { wins: 0, losses: 0 }, convRecent: null, convBefore: null,
  };
  const decided = games.filter((g) => g.verdicts?.length && (g.result === "win" || g.result === "lose")).sort((a, b) => b.playedAt - a.playedAt);
  const behind: boolean[] = []; // 新しい順
  const converted: boolean[] = [];
  let dropSum = 0, dropN = 0;
  for (const g of decided) {
    for (const v of g.verdicts!) {
      if (v.side !== g.mySide) continue;
      const b = s.bands[BANDS.findIndex((x) => v.ply <= x.to)];
      b.moves++;
      if (v.kind === "blunder" || v.kind === "mistake") b.bad++;
    }
    const win = g.result === "win";
    if (g.usiMoves.length >= 60) {
      const w60 = myWinRateAt(g, 60);
      const w40 = myWinRateAt(g, 40);
      if (w60 != null) {
        const r = w60 >= AHEAD ? s.at60.ahead : w60 <= BEHIND ? s.at60.behind : s.at60.even;
        if (win) r.wins++; else r.losses++;
        behind.push(w60 <= BEHIND);
        if (w40 != null) { dropSum += w60 - w40; dropN++; }
      }
    }
    // 30手目以降に一度でも勝勢になったか
    let best = 0;
    for (let i = 30; i < g.analysis.length; i++) best = Math.max(best, myWinRateAt(g, i) ?? 0);
    if (best >= WINNING) {
      if (win) s.conv.wins++; else s.conv.losses++;
      converted.push(win);
    }
  }
  const block = (xs: boolean[]): Block | null => (xs.length ? { n: xs.length, hit: xs.filter(Boolean).length } : null);
  s.behindRecent = block(behind.slice(0, 10));
  s.behindBefore = block(behind.slice(10, 20));
  s.convRecent = block(converted.slice(0, 10));
  s.convBefore = block(converted.slice(10, 20));
  s.drop40to60 = dropN ? dropSum / dropN : null;
  return s;
}
