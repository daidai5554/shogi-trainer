// 対局の振り返り画面: 評価値グラフ・盤面・悪手一覧・AIの読み筋。
import { Color, Record } from "tsshogi";
import { bestLine, extendPv, usiToJapanese } from "../analysis";
import { engine } from "../engine";
import { BoardView, type Arrow } from "../board";
import * as db from "../db";
import { enqueue, jobStatus, onGameAnalyzed, onJobChange } from "../jobs";
import { opposite, recordOf, toResult, winnerOf } from "../kifu";
import { negate, scoreText, winRate } from "../score";
import { PHASE_JA } from "../stats";
import type { Game, MoveVerdict, Score } from "../types";
import { askClaude } from "../explain";
import { hangText } from "../hang";
import { timeComment, timeUse } from "../timeuse";
import { playHref } from "./play";
import { confirmDialog, fmtSec, h, pct, toast } from "../ui";
import { RESULT_JA, SOURCE_JA, opponentOf } from "./common";

const MARK = { blunder: "??", mistake: "?", dubious: "?!" } as const;
const KIND_JA = { blunder: "悪手", mistake: "疑問手", dubious: "緩手" } as const;

export async function gameView(root: HTMLElement, args: string[]) {
  let game = await db.getGame(args[0] ?? "");
  if (!game) {
    root.append(h("p", {}, "対局が見つかりません。"), h("a", { class: "btn", href: "#/games" }, "棋譜一覧へ"));
    return;
  }
  let record = recordOf(game);
  let ply = 0;
  let showBest = true;
  let pv: { baseSfen: string; moves: string[]; idx: number; title: string } | null = null;

  const header = h("div", { class: "game-header" });
  const graph = h("div", { class: "graph" });
  const points = h("details", { class: "card points" });
  const timeBox = h("details", { class: "card points" });
  const boardView = new BoardView(record.position);
  const controls = h("div", { class: "controls" });
  const info = h("div", { class: "card info" });
  const moveList = h("div", { class: "move-list" });
  const actions = h("div", { class: "card actions" });
  root.append(header, graph, points, timeBox, boardView.el, controls, info, h("h2", {}, "指し手"), moveList, actions);

  const total = () => game!.usiMoves.length;
  const verdictOf = (p: number): MoveVerdict | undefined => game!.verdicts?.find((v) => v.ply === p);
  /** 局面 i(=i手目を指した後)の、自分から見た評価 */
  const myScoreAt = (i: number): Score | null => {
    const a = game!.analysis[i];
    if (!a?.lines[0]) return null;
    const sideToMove = i % 2 === 0 ? (record.initialPosition.color === Color.BLACK ? "black" : "white") : (record.initialPosition.color === Color.BLACK ? "white" : "black");
    return sideToMove === game!.mySide ? a.lines[0].score : negate(a.lines[0].score);
  };

  function drawHeader() {
    const g = game!;
    const opp = opponentOf(g);
    const resultSel = h("select", { class: `result-select ${g.result}` }) as HTMLSelectElement;
    for (const r of ["win", "lose", "draw", "unknown"] as const) resultSel.append(h("option", { value: r }, RESULT_JA[r]));
    resultSel.value = g.result;
    resultSel.addEventListener("change", async () => {
      g.result = resultSel.value as Game["result"];
      g.resultAuto = false;
      await db.putGame(g);
      drawHeader();
    });
    header.replaceChildren(
      h("div", { class: "title-row" },
        h("h1", {}, `vs ${opp.name}`, opp.rating ? h("small", { class: "muted" }, ` ${opp.rating}`) : ""),
        resultSel),
      h("div", { class: "small muted" },
        `${g.mySide === "black" ? "☗先手" : "☖後手"}・${SOURCE_JA[g.source]}`,
        g.timeControl ? `・${g.timeControl}` : "",
        `・${g.moveCount}手`, g.resultReason ? `（${g.resultReason}）` : "",
        g.result === "unknown" ? "・勝敗を選んでください" : ""),
      g.strategy ? h("div", { class: "tags" },
        h("span", { class: "tag" }, g.strategy.myOpening),
        h("span", { class: "tag" }, g.strategy.label),
        g.strategy.oppCastle !== "その他" && g.strategy.oppCastle !== "不明" ? h("span", { class: "tag" }, "相手: " + g.strategy.oppCastle) : "") : "",
    );
  }

  /** 自分の1手ごとの考慮時間(30秒で頭打ち)。悪手・疑問手は赤 */
  function timeBars(n: number, W: number): string {
    const g = game!;
    const H = 34, CAP = 30_000;
    let bars = "", total = 0, count = 0;
    record.moves.forEach((node, p) => {
      if (p === 0) return;
      const v = verdictOf(p);
      const mine = v ? v.side === g.mySide : (p % 2 === 1) === (g.mySide === "black");
      if (!mine) return;
      const ms = node.elapsedMs || 0;
      total += ms; count++;
      const hh = Math.max(1, (Math.min(ms, CAP) / CAP) * H);
      const bad = v?.kind === "blunder" || v?.kind === "mistake";
      bars += `<rect x="${((p - 0.5) / n * W).toFixed(1)}" y="${(H - hh).toFixed(1)}" width="${Math.max(1.2, W / n * 0.9).toFixed(1)}" height="${hh.toFixed(1)}" class="tbar${bad ? " bad" : ""}"/>`;
    });
    if (!count || total === 0) return "";
    return `<svg class="tbars" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}</svg>
      <div class="graph-label"><span>あなたの考慮時間（赤=悪手・疑問手、30秒で頭打ち）</span><span>平均${(total / count / 1000).toFixed(1)}秒</span></div>`;
  }

  /** この対局のポイント: 勝率が大きく動いた手(両者)を最大3つ */
  function drawPoints() {
    const g = game!;
    if (!g.verdicts) { points.replaceChildren(); return; }
    const count = (side: "me" | "opp", k: string) => g.verdicts!.filter((v) => (v.side === g.mySide) === (side === "me") && v.kind === k).length;
    const mine = g.verdicts.filter((v) => v.side === g.mySide);
    const avg = mine.length ? mine.reduce((a, v) => a + v.lossWin, 0) / mine.length : 0;
    const hangs = mine.filter((v) => v.hang);
    const top = [...g.verdicts].filter((v) => v.lossWin >= 0.15).sort((a, b) => b.lossWin - a.lossWin).slice(0, 3).sort((a, b) => a.ply - b.ply);
    points.replaceChildren(
      h("summary", { class: "small" },
        h("b", {}, "この対局のポイント"), `　あなた 悪手${count("me", "blunder")}・疑問手${count("me", "mistake")}`,
        hangs.length ? h("span", { class: "bad" }, `・タダ${hangs.filter((v) => !v.hang!.repeat).length}`) : ""),
      h("div", { class: "small", style: "margin-top:6px" },
        `1手あたりの損失 ${(avg * 100).toFixed(1)}%　`,
        h("span", { class: "muted" }, `相手 悪手${count("opp", "blunder")}・疑問手${count("opp", "mistake")}`)),
      ...(top.length ? [h("div", { class: "small muted", style: "margin-top:6px" }, "勝負の分かれ目（タップで移動）")] : []),
      ...top.map((v) => h("button", { class: "list-btn small", onclick: () => goto(v.ply) },
        `${v.ply}手目 ${record.moves[v.ply]?.displayText ?? ""}（${v.side === g.mySide ? "あなた" : "相手"}）勝率 −${pct(v.lossWin)}`,
        v.allowedMate ? "・頓死" : v.missedMate ? "・詰み逃し" : v.hang ? "・タダ" : "")),
      ...(hangs.length ? [h("div", { class: "small muted", style: "margin-top:6px" }, "駒をタダで取られた手（タップで移動）")] : []),
      ...hangs.map((v) => h("button", { class: "list-btn small", onclick: () => goto(v.ply) },
        `${v.ply}手目 ${record.moves[v.ply]?.displayText ?? ""}　`, h("span", { class: "muted" }, v.hang!.repeat ? "（同じ狙いを続けて見落とし）" : hangText(v.hang!)))),
    );
  }

  /** 時間の使い方(切れ負け): 40手目・80手目の残り時間を目安と比べる */
  function drawTime() {
    const g = game!;
    const t = timeUse(g, record);
    if (!t) { timeBox.replaceChildren(); timeBox.hidden = true; return; }
    timeBox.hidden = false;
    const n = Math.max(1, total());
    const W = 360, H = 70;
    const x = (p: number) => ((p / n) * W).toFixed(1);
    const y = (ms: number) => (H - (ms / t.limitMs) * H).toFixed(1);
    const line = [`0,${y(t.limitMs)}`, ...t.curve.map((c) => `${x(c.ply)},${y(c.remainingMs)}`)].join(" ");
    // 目安の線: 開始 → 40手目 → 80手目 (対局の手数まで)
    const guide: [number, number][] = [[0, t.limitMs], [40, t.limitMs * 0.8], [80, t.limitMs * 0.3]];
    const gpts: string[] = [];
    for (let i = 0; i < guide.length; i++) {
      const [p, ms] = guide[i];
      if (p <= n) { gpts.push(`${x(p)},${y(ms)}`); continue; }
      const [p0, ms0] = guide[i - 1];
      gpts.push(`${x(n)},${y(ms0 + ((ms - ms0) * (n - p0)) / (p - p0))}`);
      break;
    }
    const dots = t.marks.map((m) => `<circle cx="${x(m.ply)}" cy="${y(m.remainingMs)}" r="4" class="tmark ${m.ok ? "ok" : "ng"}"/>`).join("");
    const svg = h("div", { class: "time-graph" });
    svg.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <polyline class="tguide" points="${gpts.join(" ")}"/>
      <polyline class="tcurve" points="${line}"/>${dots}</svg>
      <div class="graph-label"><span>あなたの残り時間（点線=目安）</span><span>終局時 ${fmtSec(t.finalRemainingMs)}</span></div>`;
    const c = timeComment(t, g);
    timeBox.replaceChildren(
      h("summary", { class: "small" },
        h("b", {}, "時間の使い方"), "　",
        ...(t.marks.length
          ? t.marks.map((m) => h("span", { class: m.ok ? "good" : "bad" }, `${m.ply}手目 ${fmtSec(m.remainingMs)}${m.ok ? "◯" : "△"}　`))
          : [h("span", { class: "muted" }, `終局時 残り${fmtSec(t.finalRemainingMs)}`)])),
      svg,
      ...t.marks.map((m) => h("div", { class: "kv" },
        h("span", {}, `${m.ply}手目の残り`, h("span", { class: "muted" }, `（目安 ${fmtSec(m.targetMs)}以上）`)),
        h("b", { class: m.ok ? "good" : "bad" }, fmtSec(m.remainingMs)))),
      h("div", { class: `small ${c.good ? "good" : ""}`, style: "margin-top:6px" }, c.text),
      ...(t.longest.length ? [h("div", { class: "small muted", style: "margin-top:6px" }, "長く考えた手（タップで移動）")] : []),
      ...t.longest.map((m) => {
        const v = verdictOf(m.ply);
        const bad = v?.kind === "blunder" || v?.kind === "mistake";
        return h("button", { class: "list-btn small", onclick: () => goto(m.ply) },
          `${m.ply}手目 ${record.moves[m.ply]?.displayText ?? ""}（${fmtSec(m.elapsedMs)}）`,
          v ? h("span", { class: bad ? "bad" : "muted" }, bad ? `　${KIND_JA[v.kind as "blunder" | "mistake"]}` : "　問題なし") : "");
      }),
    );
  }

  function drawGraph() {
    const n = total();
    const W = 360, H = 110;
    const pts: string[] = [];
    for (let i = 0; i <= n; i++) {
      const s = myScoreAt(i);
      if (!s) continue;
      const x = (i / Math.max(1, n)) * W;
      const y = H - winRate(s) * H;
      pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }
    const dots = (game!.verdicts ?? [])
      .filter((v) => v.kind === "blunder" || v.kind === "mistake")
      .map((v) => {
        const s = myScoreAt(v.ply);
        if (!s) return "";
        const mine = v.side === game!.mySide;
        return `<circle cx="${((v.ply / n) * W).toFixed(1)}" cy="${(H - winRate(s) * H).toFixed(1)}" r="${mine ? 4 : 3}" class="dot ${mine ? "mine" : "theirs"} ${v.kind}"/>`;
      }).join("");
    const cx = (ply / Math.max(1, n)) * W;
    const area = pts.length ? `<polygon class="area" points="0,${H} ${pts.join(" ")} ${W},${H}"/>` : "";
    graph.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <rect class="bg" x="0" y="0" width="${W}" height="${H}"/>
      <line class="mid" x1="0" y1="${H / 2}" x2="${W}" y2="${H / 2}"/>
      ${area}
      <polyline class="line" points="${pts.join(" ")}"/>
      ${dots}
      <line class="cursor" x1="${cx}" y1="0" x2="${cx}" y2="${H}"/>
    </svg>
    <div class="graph-label"><span>あなたの勝率</span>${pts.length < n + 1 && !game!.analysisDone ? `<span>解析中…</span>` : ""}</div>
    ${timeBars(n, W)}`;
    const svg = graph.querySelector("svg")!;
    const jump = (ev: PointerEvent) => {
      const r = svg.getBoundingClientRect();
      const p = Math.round(((ev.clientX - r.left) / r.width) * n);
      goto(Math.max(0, Math.min(n, p)));
    };
    svg.addEventListener("pointerdown", (e) => { jump(e); svg.setPointerCapture(e.pointerId); });
    svg.addEventListener("pointermove", (e) => { if (e.buttons) jump(e); });
  }

  function drawBoard() {
    const g = game!;
    const flipped = g.mySide === "white";
    const names = { blackName: g.black, whiteName: g.white };
    if (pv) {
      const r = Record.newByUSI(`sfen ${pv.baseSfen} moves ${pv.moves.join(" ")}`);
      if (r instanceof Error) { pv = null; return drawBoard(); }
      r.goto(pv.idx);
      const next = pv.moves[pv.idx];
      boardView.update(r.position, {
        flipped, ...names,
        lastMoveUsi: pv.idx > 0 ? pv.moves[pv.idx - 1] : null,
        arrows: next ? [{ usi: next, color: "pv" }] : [],
      });
      return;
    }
    record.goto(ply);
    // 矢印は「直前の手」について: 緑=AIが推奨した手、赤=実戦で指した手(悪手などのとき)
    const arrows: Arrow[] = [];
    if (showBest && ply > 0) {
      const best = bestLine(g.analysis[ply - 1])?.pv[0];
      const played = g.usiMoves[ply - 1];
      if (best && best !== played) {
        arrows.push({ usi: best, color: "best" });
        if (verdictOf(ply)?.kind) arrows.push({ usi: played, color: "played" });
      }
    }
    boardView.update(record.position, { flipped, ...names, lastMoveUsi: ply > 0 ? g.usiMoves[ply - 1] : null, arrows });
  }

  function drawControls() {
    const n = total();
    if (pv) {
      controls.replaceChildren(
        h("button", { class: "ctl", onclick: () => { pv!.idx = 0; drawAll(); } }, "⏮"),
        h("button", { class: "ctl", onclick: () => { pv!.idx = Math.max(0, pv!.idx - 1); drawAll(); } }, "◀"),
        h("span", { class: "ctl-label" }, `読み筋 ${pv.idx}/${pv.moves.length}`),
        h("button", { class: "ctl", onclick: () => { pv!.idx = Math.min(pv!.moves.length, pv!.idx + 1); drawAll(); } }, "▶"),
        h("button", { class: "ctl wide", onclick: () => { pv = null; drawAll(); } }, "実戦に戻る"),
      );
      return;
    }
    const nextMine = () => {
      const v = (game!.verdicts ?? []).find((v) => v.ply > ply && v.side === game!.mySide && (v.kind === "blunder" || v.kind === "mistake"));
      if (v) goto(v.ply); else toast("この先に自分の悪手はありません");
    };
    controls.replaceChildren(
      h("button", { class: "ctl", onclick: () => goto(0) }, "⏮"),
      h("button", { class: "ctl", onclick: () => goto(ply - 1) }, "◀"),
      h("span", { class: "ctl-label" }, `${ply}/${n}`),
      h("button", { class: "ctl", onclick: () => goto(ply + 1) }, "▶"),
      h("button", { class: "ctl", onclick: () => goto(n) }, "⏭"),
      h("button", { class: "ctl wide", onclick: nextMine }, "悪手へ ▶"),
    );
  }

  function pvLine(sfen: string, moves: string[], title: string): HTMLElement {
    const ja = usiToJapanese(sfen, moves, 12);
    return h("div", { class: "pv" },
      h("div", { class: "pv-moves" }, ja.join(" ")),
      h("button", { class: "btn small", onclick: () => { pv = { baseSfen: sfen, moves: moves.slice(0, 20), idx: 0, title }; drawAll(); } }, "盤で再生"));
  }

  function askButton(v: MoveVerdict, sfen: string, bestScore: Score, bestPv: string[]): HTMLElement {
    const g = game!;
    const mine = v.side === g.mySide;
    const after = g.analysis[v.ply]?.lines[0];
    return h("button", {
      class: "btn small ask", onclick: async () => {
        // 読み筋が短いときは、AIが使えれば続きを読ませる
        let pv = bestPv;
        const target = bestScore.kind === "mate" && bestScore.win ? bestScore.v : 8;
        if (pv.length < target && engine.state === "ready") {
          toast("読み筋を延ばしています…");
          pv = await extendPv(engine.search.bind(engine), `sfen ${sfen}`, pv, Math.min(target, 15));
        }
        await askClaude({
        sfen, side: v.side, mine,
        playedUsi: v.usi, playedScore: after ? negate(after.score) : null,
        bestPv: pv, bestScore,
        phase: v.phase, opening: g.strategy?.label,
        myRating: g.mySide === "black" ? g.blackRating : g.whiteRating,
        missedMate: v.missedMate, allowedMate: v.allowedMate, hang: v.hang,
        // 相手の悪手なら、自分がどう咎めるべきだったかも聞く
        punishPv: !mine && after ? after.pv : undefined,
        punishScore: !mine && after ? after.score : undefined,
        });
      },
    }, mine ? "💬 Claudeに解説してもらう" : "💬 咎め方をClaudeに聞く");
  }

  function drawInfo() {
    const g = game!;
    const parts: (HTMLElement | string)[] = [];
    if (pv) {
      parts.push(h("b", {}, pv.title), h("p", { class: "small" }, usiToJapanese(pv.baseSfen, pv.moves, 20).map((m, i) => (i === pv!.idx - 1 ? `【${m}】` : m)).join(" ")));
      info.replaceChildren(...parts);
      return;
    }
    // 現在局面の形勢
    const cur = myScoreAt(ply);
    if (cur) {
      parts.push(h("div", { class: "eval-row" },
        h("span", {}, "形勢（あなた）"),
        h("b", { class: winRate(cur) >= 0.5 ? "good" : "bad" }, `${pct(winRate(cur))}`),
        h("span", { class: "muted" }, `評価値 ${scoreText(cur)}`)));
    } else if (!g.analysisDone) {
      parts.push(h("p", { class: "muted" }, "この局面はまだ解析されていません。"));
    }
    // 直前の手の判定
    if (ply > 0) {
      const v = verdictOf(ply);
      const node = record.moves[ply];
      const mine = (ply % 2 === 1) === (record.initialPosition.color === Color.BLACK ? g.mySide === "black" : g.mySide === "white");
      const title = h("div", { class: "move-title" },
        h("b", {}, `${ply}手目 ${node?.displayText ?? ""}`),
        mine ? h("span", { class: "tag mine" }, "あなた") : h("span", { class: "tag" }, "相手"),
        v?.kind ? h("span", { class: `tag ${v.kind}` }, `${KIND_JA[v.kind]} ${MARK[v.kind]}`) : "",
        v?.missedMate ? h("span", { class: "tag blunder" }, "詰み逃し") : "",
        v?.allowedMate ? h("span", { class: "tag blunder" }, "頓死") : "",
        v?.hang ? h("span", { class: "tag blunder" }, "タダ") : "");
      parts.push(title);
      if (v?.hang) parts.push(h("div", { class: "small hang-note" }, hangText(v.hang)));
      if (v) {
        parts.push(h("div", { class: "small muted" },
          `${PHASE_JA[v.phase]}・考慮${fmtSec(v.elapsedMs)}`,
          v.remainingMs != null ? `・残り${fmtSec(v.remainingMs)}` : "",
          v.lossWin >= 0.01 ? `・勝率 −${pct(v.lossWin)}` : ""));
      }
      const before = g.analysis[ply - 1];
      const best = bestLine(before);
      const free = before?.lines[0];
      if (best && best.pv.length && best.pv[0] !== g.usiMoves[ply - 1]) {
        record.goto(ply - 1);
        const sfen = record.position.sfen;
        parts.push(h("div", { class: "best" },
          h("div", {}, h("span", { class: "label best" }, before?.style ? "AIの推奨（振り飛車）" : "AIの推奨"), ` ${usiToJapanese(sfen, best.pv, 1)[0] ?? ""}`, h("span", { class: "muted" }, `（${scoreText(mine ? best.score : negate(best.score))}）`)),
          before?.style && free?.pv[0] ? h("div", { class: "small muted" }, `※居飛車も含めた最善は ${usiToJapanese(sfen, free.pv, 1)[0] ?? ""}（${scoreText(free.score)}）`) : "",
          pvLine(sfen, best.pv, `${ply}手目のAI推奨手順`),
          v && (v.kind || v.missedMate || v.allowedMate) ? askButton(v, sfen, best.score, best.pv) : ""));
        record.goto(ply);
      } else if (best && best.pv[0] === g.usiMoves[ply - 1]) {
        parts.push(h("div", { class: "small good" }, before?.style ? "振り飛車での最善手と一致" : "AIの最善手と一致"));
      }
    }
    // 現在局面のAIの読み
    const a = g.analysis[ply];
    if (a?.lines[0]?.pv.length && ply < total()) {
      record.goto(ply);
      parts.push(h("details", { class: "small" },
        h("summary", {}, "この局面のAIの読み"),
        pvLine(record.position.sfen, a.lines[0].pv, `${ply}手目以降のAIの読み`)));
    }
    if (ply < total()) {
      record.goto(ply);
      parts.push(h("a", { class: "btn small", href: playHref(record.position.sfen, g.mySide, `${g.id}:${ply}`) }, "▶ この局面からAIと指す"));
    }
    parts.push(h("label", { class: "check small" },
      h("input", { type: "checkbox", ...(showBest ? { checked: true } : {}), onchange: (e: Event) => { showBest = (e.target as HTMLInputElement).checked; drawBoard(); } }),
      " 盤に矢印を表示（直前の手について 緑: AI推奨、赤: 実戦）"));
    info.replaceChildren(...parts);
  }

  function drawMoveList() {
    const g = game!;
    moveList.replaceChildren(...record.moves.slice(1).map((node, i) => {
      const p = i + 1;
      const v = verdictOf(p);
      const mine = v ? v.side === g.mySide : false;
      const cls = ["mv", mine ? "mine" : "", v?.kind ?? "", p === ply ? "current" : ""].join(" ");
      return h("button", { class: cls, onclick: () => goto(p) }, `${p} ${node.displayText}${v?.kind ? MARK[v.kind] : ""}`);
    }));
    // 一覧の中だけをスクロールする(scrollIntoView はページ全体も動かしてしまうため使わない)
    const cur = moveList.querySelector<HTMLElement>(".current");
    if (cur) {
      const top = cur.getBoundingClientRect().top - moveList.getBoundingClientRect().top + moveList.scrollTop;
      if (top < moveList.scrollTop) moveList.scrollTop = top;
      else if (top + cur.offsetHeight > moveList.scrollTop + moveList.clientHeight) moveList.scrollTop = top + cur.offsetHeight - moveList.clientHeight;
    }
  }

  function drawActions() {
    const g = game!;
    const running = jobStatus().gameId === g.id;
    actions.replaceChildren(
      h("h2", {}, "この対局の操作"),
      !g.analysisDone
        ? h("p", { class: "small muted" }, running ? "解析中です。この画面を開いたままにしておくと早く終わります。" : "解析の順番待ちです。")
        : "",
      h("div", { class: "row wrap" },
        h("button", {
          class: "btn", onclick: async () => {
            const winner = winnerOf(g);
            g.mySide = opposite(g.mySide);
            g.result = toResult(winner, g.mySide);
            g.verdicts = null; g.analysisDone = false; g.strategy = null;
            await db.putGame(g);
            for (const p of await db.problemsOfGame(g.id)) await db.deleteProblem(p.id);
            enqueue(g.id, true);
            drawAll();
          },
        }, "先後を入れ替える"),
        h("button", {
          class: "btn", onclick: async () => {
            const nodes = (await db.getSettings()).analysisNodes * 3;
            g.analysis = g.analysis.map((a) => (a && a.nodes >= nodes ? a : null));
            g.analysisDone = false;
            await db.putGame(g);
            enqueue(g.id, true, nodes);
            toast("3倍の深さで解析し直します");
            drawAll();
          },
        }, "深く解析し直す"),
        h("button", {
          class: "btn danger", onclick: async () => {
            if (!confirmDialog("この対局と、そこから作った問題を削除しますか？")) return;
            await db.deleteGame(g.id);
            location.hash = "#/games";
          },
        }, "削除"),
      ),
      h("details", { class: "small" }, h("summary", {}, "元の棋譜"), h("pre", { class: "kif" }, g.kif)),
    );
  }

  function goto(p: number) {
    ply = Math.max(0, Math.min(total(), p));
    pv = null;
    drawAll(false);
  }

  function drawAll(full = true) {
    if (full) { drawHeader(); drawActions(); drawPoints(); drawTime(); }
    drawGraph();
    drawBoard();
    drawControls();
    drawInfo();
    drawMoveList();
  }

  // 最初は自分の最初の悪手を表示
  const first = (game.verdicts ?? []).find((v) => v.side === game!.mySide && v.kind === "blunder") ??
    (game.verdicts ?? []).find((v) => v.side === game!.mySide && v.kind === "mistake");
  if (first) ply = first.ply;
  drawAll();

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") pv ? (pv.idx = Math.max(0, pv.idx - 1), drawAll(false)) : goto(ply - 1);
    if (e.key === "ArrowRight") pv ? (pv.idx = Math.min(pv.moves.length, pv.idx + 1), drawAll(false)) : goto(ply + 1);
  };
  window.addEventListener("keydown", onKey);

  let lastDone = -1;
  const offJob = onJobChange(async () => {
    const s = jobStatus();
    if (s.gameId !== game!.id) return;
    if (s.done - lastDone < 5 && s.done !== s.total) return;
    lastDone = s.done;
    const g = await db.getGame(game!.id);
    if (g) { game = g; drawGraph(); if (!pv) drawInfo(); }
  });
  const offDone = onGameAnalyzed(async (g) => {
    if (g.id !== game!.id) return;
    game = (await db.getGame(g.id)) ?? g;
    record = recordOf(game);
    drawAll();
  });
  return () => { window.removeEventListener("keydown", onKey); offJob(); offDone(); };
}
