// タダ(駒のただ取られ・駒損)の判定。
// 悪手・疑問手のうち、相手の最善の応手で駒を損する手を見つける。AIの読み(保存済み)と駒の取り合いの計算だけで判定する。
import { Color, Move, PieceType, Position, Square, standardPieceName } from "tsshogi";
import type { Hang } from "./types";

/** 駒の価値(盤上)。歩=1 を基準にしたおおよその値 */
const VALUE: { [t in PieceType]: number } = {
  [PieceType.PAWN]: 1, [PieceType.LANCE]: 3, [PieceType.KNIGHT]: 4, [PieceType.SILVER]: 5, [PieceType.GOLD]: 6,
  [PieceType.BISHOP]: 8, [PieceType.ROOK]: 10, [PieceType.KING]: 100,
  [PieceType.PROM_PAWN]: 6, [PieceType.PROM_LANCE]: 6, [PieceType.PROM_KNIGHT]: 6, [PieceType.PROM_SILVER]: 6,
  [PieceType.HORSE]: 10, [PieceType.DRAGON]: 12,
};
/** これ以上の損をタダ(駒損)とみなす。香1枚ぶん */
const MIN_LOSS = 3;

const FILE_JA = "０１２３４５６７８９";
const RANK_JA = "〇一二三四五六七八九";
function squareJa(sq: Square): string {
  return FILE_JA[sq.file] + RANK_JA[sq.rank];
}

/** 手番側が to の駒を取る手のうち、一番安い駒で取る手 */
function cheapestCapture(pos: Position, to: Square): Move | null {
  let best: Move | null = null;
  let bestV = Infinity;
  for (const from of pos.listAttackers(to)) {
    const pc = pos.board.at(from);
    if (!pc || pc.color !== pos.color) continue;
    let m = pos.createMove(from, to);
    if (!m) continue;
    if (!pos.isValidMove(m)) {
      m = m.withPromote();
      if (!pos.isValidMove(m)) continue;
    }
    if (VALUE[pc.type] < bestV) { bestV = VALUE[pc.type]; best = m; }
  }
  return best;
}

/** to での駒の取り合いで、手番側が得する駒の価値(取らないほうが良ければ 0) */
export function exchangeGain(pos: Position, to: Square, depth = 0): number {
  const victim = pos.board.at(to);
  if (!victim || victim.color === pos.color || depth > 12) return 0;
  const m = cheapestCapture(pos, to);
  if (!m) return 0;
  const next = pos.clone();
  if (!next.doMove(m)) return 0;
  return Math.max(0, VALUE[victim.type] - exchangeGain(next, to, depth + 1));
}

/** m で駒を取ったあと、取り返しまで含めた得(m を指す側から見た値) */
function captureGain(pos: Position, m: Move): number {
  const victim = pos.board.at(m.to);
  if (!victim || victim.color === pos.color) return 0;
  const next = pos.clone();
  if (!next.doMove(m)) return 0;
  return VALUE[victim.type] - exchangeGain(next, m.to);
}

function capturedValue(m: Move): number {
  return m.capturedPieceType ? VALUE[m.capturedPieceType] : 0;
}

/**
 * before(自分の手番)で usi を指した結果、相手の最善の応手 oppPv で駒を損するかを調べる。
 * 駒を取りながらの手(駒の交換・切り合い)は、差し引きで損が大きいときだけ数える。
 * bestUsi(AIの最善手)を指してもその駒が取られる状態のままなら、駒より速度が大事な局面なので数えない。
 */
export function detectHang(before: Position, usi: string, oppPv: string[], bestUsi?: string): Hang | null {
  const my = before.createMoveByUSI(usi);
  if (!my || !oppPv.length) return null;
  const after = before.clone();
  if (!after.doMove(my)) return null;
  const me = before.color;
  const gained = capturedValue(my);
  /** 最善手を指しても、sq の駒が同じように取られてしまうか */
  const lostAnyway = (sq: Square): boolean => {
    const best = bestUsi ? before.createMoveByUSI(bestUsi) : null;
    if (!best) return false;
    const p = before.clone();
    if (!p.doMove(best)) return false;
    const piece = p.board.at(sq);
    return !!piece && piece.color === me && exchangeGain(p, sq) >= MIN_LOSS;
  };

  // 1. 相手の次の手で、すぐ取られる
  const m0 = after.createMoveByUSI(oppPv[0]);
  if (!m0 || !after.isValidMove(m0)) return null;
  const victim0 = after.board.at(m0.to);
  if (victim0 && victim0.color === me && VALUE[victim0.type] >= MIN_LOSS) {
    const movedPiece = m0.to.equals(my.to);
    // 駒を取って取り返される手は「交換・切り合い」。タダとは別の間違いなので数えない
    if (movedPiece && gained >= MIN_LOSS) return null;
    const loss = captureGain(after, m0) - gained;
    if (loss < MIN_LOSS) return null;
    let cause: Hang["cause"];
    if (movedPiece) cause = "moved";
    else {
      if (lostAnyway(m0.to)) return null;
      // 指す前から取られる状態だったか(相手の手番にして確かめる)
      const flipped = before.clone();
      flipped.setColor(me === Color.BLACK ? Color.WHITE : Color.BLACK);
      cause = exchangeGain(flipped, m0.to) >= MIN_LOSS ? "ignored" : "exposed";
    }
    return { cause, piece: standardPieceName(victim0.type), square: squareJa(m0.to), loss, drop: movedPiece && !(my.from instanceof Square) };
  }

  // 2. 相手の次の手(両取り・王手など)のあと、最善で受けても駒を取られる
  if (oppPv.length < 3) return null;
  const p1 = after.clone();
  if (!p1.doMove(m0)) return null;
  const m1 = p1.createMoveByUSI(oppPv[1]);
  if (!m1 || !p1.isValidMove(m1)) return null;
  const p2 = p1.clone();
  p2.doMove(m1);
  const m2 = p2.createMoveByUSI(oppPv[2]);
  if (!m2 || !p2.isValidMove(m2)) return null;
  const victim2 = p2.board.at(m2.to);
  if (!victim2 || victim2.color !== me || VALUE[victim2.type] < MIN_LOSS) return null;
  const loss = captureGain(p2, m2) + capturedValue(m0) - capturedValue(m1) - gained;
  if (loss < MIN_LOSS || lostAnyway(m2.to)) return null;
  return { cause: "tactic", piece: standardPieceName(victim2.type), square: squareJa(m2.to), loss, drop: false };
}

/** タダの内容を1文で説明する */
export function hangText(x: Hang): string {
  const what = `${x.square}の${x.piece}`;
  switch (x.cause) {
    case "moved": return `${what}を、取られる所に${x.drop ? "打ちました" : "動かしました"}。`;
    case "ignored": return `${what}が取られる状態だったのに、別の手を指しました（相手の狙いの見落とし）。`;
    case "exposed": return `この手で${what}の守りが外れ、取られる形になりました。`;
    case "tactic": return `相手の次の手（両取りなど）で、${what}を取られる形になりました。`;
  }
}

export const HANG_CAUSE_JA: { [c in Hang["cause"]]: string } = {
  moved: "取られる所に動かした",
  ignored: "相手の狙いを見落とした",
  exposed: "自分の手で守りが外れた",
  tactic: "両取りなどを食らった",
};
