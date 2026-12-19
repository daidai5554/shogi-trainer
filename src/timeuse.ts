// 切れ負けの時間の使い方: 40手目・80手目の残り時間を目安と比べる。
// 棋譜の消費時間だけで計算するので、AIの解析が終わっていなくても表示できる。
import { Color, Move, type Record } from "tsshogi";
import { recordOf } from "./kifu";
import type { Game } from "./types";

/** 残り時間の目安(持ち時間に対する割合)。10分切れ負けなら 40手目で8分・80手目で3分 */
export const TIME_TARGETS = [{ ply: 40, frac: 0.8 }, { ply: 80, frac: 0.3 }] as const;

/** 負けた対局で、持ち時間のこの割合以上を残していたら「時間を残して負けた」と数える */
export const LEFT_OVER = 0.3;

export interface TimeMark { ply: number; remainingMs: number; targetMs: number; ok: boolean }

export interface TimeUse {
  limitMs: number;
  marks: TimeMark[]; // 対局がその手数まで進んだものだけ
  curve: { ply: number; remainingMs: number }[]; // 自分の各手を指した後の残り時間
  longest: { ply: number; elapsedMs: number }[]; // 長く考えた手(上位3つ・20秒以上)
  finalRemainingMs: number;
  timeout: boolean; // 時間切れで負けた
}

export function timeUse(game: Game, record: Record = recordOf(game)): TimeUse | null {
  const limit = game.timeLimitMs;
  if (limit == null) return null;
  const blackFirst = record.initialPosition.color === Color.BLACK;
  const curve: TimeUse["curve"] = [];
  const mine: { ply: number; elapsedMs: number }[] = [];
  let used = 0;
  record.moves.forEach((node, p) => {
    if (p === 0 || !(node.move instanceof Move)) return;
    const side = (p % 2 === 1) === blackFirst ? "black" : "white";
    if (side !== game.mySide) return;
    const ms = node.elapsedMs || 0;
    used += ms;
    mine.push({ ply: p, elapsedMs: ms });
    curve.push({ ply: p, remainingMs: Math.max(0, limit - used) });
  });
  if (!curve.length || used === 0) return null; // 消費時間の無い棋譜
  const remainingAt = (ply: number) => {
    let r = limit;
    for (const c of curve) { if (c.ply > ply) break; r = c.remainingMs; }
    return r;
  };
  const marks = TIME_TARGETS
    .filter((t) => game.usiMoves.length >= t.ply)
    .map((t) => {
      const remainingMs = remainingAt(t.ply);
      const targetMs = limit * t.frac;
      return { ply: t.ply, remainingMs, targetMs, ok: remainingMs >= targetMs };
    });
  const longest = mine.filter((m) => m.elapsedMs >= 20_000).sort((a, b) => b.elapsedMs - a.elapsedMs).slice(0, 3).sort((a, b) => a.ply - b.ply);
  return {
    limitMs: limit, marks, curve, longest,
    finalRemainingMs: curve[curve.length - 1].remainingMs,
    timeout: game.result === "lose" && /時間切れ/.test(game.resultReason),
  };
}

/** 1局の時間の使い方についての一言 */
export function timeComment(t: TimeUse, game: Game): { text: string; good: boolean } {
  const m40 = t.marks.find((m) => m.ply === 40);
  const m80 = t.marks.find((m) => m.ply === 80);
  if (m40 && !m40.ok) return { good: false, text: "序盤で時間を使いすぎです。40手目までは定跡どおりの手を考えずに指して、時間を残しましょう。" };
  if (m80 && !m80.ok) return { good: false, text: "中盤で時間を使いすぎです。80手目で目安を下回ると、終盤で読む時間が足りなくなります。" };
  if (t.timeout) return { good: false, text: "時間切れで負けました。終盤は「安全な手を速く」を優先しましょう。" };
  if (game.result === "lose" && t.finalRemainingMs >= t.limitMs * LEFT_OVER) {
    return { good: false, text: "時間を残して負けました。時間は足りているので、課題は速さではなく、指す前の確認の中身です。" };
  }
  return { good: true, text: "時間配分は目安どおりです。" };
}

export interface TimeSummary {
  limitMs: number;
  games: number;
  at: { ply: number; targetMs: number; n: number; ok: number; avgMs: number }[];
  timeouts: number;
  /** 負けた対局の数と、そのうち時間を残して(持ち時間の3割以上)負けた数 */
  lost: number;
  lostWithTime: number;
  /** 80手目の残り時間が目安以上だった対局・下回った対局の成績 */
  enough: { wins: number; losses: number };
  short: { wins: number; losses: number };
}

/** 一番よく指す持ち時間の対局(新しい順に max 局)について、時間の使い方をまとめる */
export function timeSummary(games: Game[], max = 30): TimeSummary | null {
  const counts = new Map<number, number>();
  for (const g of games) if (g.timeLimitMs != null) counts.set(g.timeLimitMs, (counts.get(g.timeLimitMs) ?? 0) + 1);
  const limit = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (limit == null) return null;
  const recent = games.filter((g) => g.timeLimitMs === limit).sort((a, b) => b.playedAt - a.playedAt).slice(0, max);
  const s: TimeSummary = {
    limitMs: limit, games: 0,
    at: TIME_TARGETS.map((t) => ({ ply: t.ply, targetMs: limit * t.frac, n: 0, ok: 0, avgMs: 0 })),
    timeouts: 0, lost: 0, lostWithTime: 0, enough: { wins: 0, losses: 0 }, short: { wins: 0, losses: 0 },
  };
  for (const g of recent) {
    let t: TimeUse | null = null;
    try { t = timeUse(g); } catch { /* 読めない棋譜は飛ばす */ }
    if (!t) continue;
    s.games++;
    if (t.timeout) s.timeouts++;
    if (g.result === "lose") {
      s.lost++;
      if (t.finalRemainingMs >= limit * LEFT_OVER) s.lostWithTime++;
    }
    for (const m of t.marks) {
      const a = s.at.find((x) => x.ply === m.ply)!;
      a.n++;
      a.avgMs += m.remainingMs;
      if (m.ok) a.ok++;
      if (m.ply === 80 && (g.result === "win" || g.result === "lose")) {
        const r = m.ok ? s.enough : s.short;
        if (g.result === "win") r.wins++; else r.losses++;
      }
    }
  }
  for (const a of s.at) if (a.n) a.avgMs /= a.n;
  return s.games ? s : null;
}
