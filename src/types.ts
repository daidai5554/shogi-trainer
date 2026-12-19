// アプリ全体で使うデータ型。IndexedDB にそのまま保存する。

export type Side = "black" | "white";
export type Result = "win" | "lose" | "draw" | "unknown";
export type Phase = "opening" | "middle" | "end";
export type Source = "wars" | "quest" | "other";

/** エンジン評価。手番側から見た値。 */
export type Score =
  | { kind: "cp"; v: number }
  | { kind: "mate"; v: number; win: boolean }; // v: 詰みまでの手数(0=詰んでいる)

export interface PVLine {
  score: Score;
  pv: string[]; // USI
}

/** 1局面ぶんの解析結果（ply手目を指す前の局面）。 */
export interface PlyAnalysis {
  ply: number; // この局面から指される手の手数(1始まり)
  lines: PVLine[]; // MultiPV。lines[0]が最善
  nodes: number;
  /** 振り飛車党の設定のとき: 居飛車の手を除いた最善(null=絞り込み不要、undefined=未確認) */
  style?: PVLine | null;
}

export type MistakeKind = "blunder" | "mistake" | "dubious";

/** タダ(駒のただ取られ・駒損)の内容 */
export interface Hang {
  /** moved: 取られる所に動かした・打った / ignored: 取られる状態を放置 / exposed: 自分の手で守りが外れた / tactic: 両取りなど(次の次で取られる) */
  cause: "moved" | "ignored" | "exposed" | "tactic";
  piece: string; // 取られた駒の名前(銀・飛 など)
  square: string; // その駒のマス(５五 など)
  loss: number; // 駒損の大きさ(歩=1・香=3・桂=4・銀=5・金=6・角=8・飛=10)
  drop: boolean; // 打った駒を取られた
  repeat?: boolean; // 前の自分の手でも同じ駒への同じ狙いを見落としていた(回数には数えない)
}

export interface MoveVerdict {
  ply: number;
  side: Side;
  usi: string;
  lossWin: number; // 勝率の低下(0..1)
  kind: MistakeKind | null;
  missedMate: boolean; // 詰みがあったのに逃した
  allowedMate: boolean; // 相手に詰みを与えた(頓死)
  /** 悪手・疑問手で駒をタダで取られた(駒損した)とき。古いデータには無い(undefined=未判定) */
  hang?: Hang | null;
  phase: Phase;
  elapsedMs: number;
  remainingMs: number | null;
}

export interface Strategy {
  myOpening: string; // 例: 角交換四間飛車
  oppOpening: string; // 例: 居飛車
  oppCastle: string; // 例: 穴熊
  label: string; // 表示用まとめ
}

export interface Game {
  id: string; // 指し手列から作るハッシュ
  kif: string;
  source: Source;
  importedAt: number;
  playedAt: number; // 開始日時が無ければ取り込み日時
  black: string;
  white: string;
  blackRating: string;
  whiteRating: string;
  timeControl: string;
  timeLimitMs: number | null; // 切れ負けの持ち時間
  mySide: Side;
  result: Result;
  resultReason: string;
  resultAuto: boolean; // 自動判定かどうか
  moveCount: number;
  usiMoves: string[];
  strategy: Strategy | null;
  analysis: (PlyAnalysis | null)[]; // index = ply-1
  analysisNodes: number;
  analysisDone: boolean;
  verdicts: MoveVerdict[] | null;
  problemsVersion?: number; // 問題作成ロジックの版。上がったら作り直す
  problemsStyle?: "furibisha" | "any"; // 問題を作ったときの戦法の設定。変わったら作り直す
  styleVersion?: number; // 振り飛車の範囲での最善(style)を調べたときの判定の版
}

export type ProblemTag = "blunder" | "mistake" | "missedMate" | "allowedMate" | "hang";

/** mistake: 自分の悪手 / book: 序盤(定跡)の確認 / tsume: 実戦の詰み局面 / punish: 相手の悪手を咎める */
export type ProblemKind = "mistake" | "book" | "tsume" | "punish";

export interface Problem {
  id: string; // gameId:ply (詰将棋は gameId:tply)
  kind?: ProblemKind; // 古いデータには無い → problemKind() で判定
  mateLen?: number; // 詰将棋の手数
  note?: string; // 問題の補足(実戦型詰将棋で駒を移した場合など)
  hang?: Hang; // 実戦でタダで取られた(駒損した)内容
  gameId: string;
  ply: number;
  sfen: string; // 出題局面
  side: Side; // 自分の手番
  playedUsi: string; // 実戦で指した手
  answers: string[]; // 正解とみなす手(USI)
  bestPv: string[];
  bestScore: Score;
  playedScore: Score | null; // 実戦の手を指した後の評価(自分から見た値)
  lossWin: number;
  phase: Phase;
  tags: ProblemTag[];
  opening: string;
  createdAt: number;
  // 間隔反復
  due: number;
  intervalDays: number;
  ease: number;
  reps: number;
  lapses: number;
  lastResult: "correct" | "wrong" | null;
  history: { at: number; ok: boolean }[];
}

export interface Settings {
  usernames: string[];
  analysisNodes: number;
  threads: number;
  speedMode?: boolean; // 早指しモード(1問30秒・詰将棋60秒)
  furibisha?: boolean; // 振り飛車党: 序盤で居飛車の手を正解にしない
  autoClipboard?: boolean; // アプリを開いたとき、コピーした棋譜を自動で取り込む(未設定=オン)
}
