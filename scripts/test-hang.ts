// タダ(駒損)の判定を確かめる: npm run test:hang
import { Position } from "tsshogi";
import { detectHang, hangText } from "../src/hang";
const cases: [string, string, string, string[], string | null, string?][] = [
  ["moved", "4k4/9/9/9/4p4/9/4S4/9/4K4 b - 1", "5g5f", ["5e5f"], "moved"],
  ["moved+守りあり(銀歩交換)", "4k4/9/9/9/4p4/9/4SK3/9/9 b - 1", "5g5f", ["5e5f"], "moved"],
  ["ignored", "4k4/9/9/9/4b4/9/P8/7R1/4K4 b - 1", "9g9f", ["5e2h+"], "ignored"],
  ["exposed", "4k4/9/9/9/4b4/9/9/6GR1/4K4 b - 1", "3h4h", ["5e2h+"], "exposed"],
  ["守られた飛車(角と交換=損2)", "4k4/9/9/9/4b4/9/P8/6GR1/4K4 b - 1", "9g9f", ["5e2h+"], null],
  ["tactic(王手飛車)", "4k4/9/9/9/8R/9/P8/9/4K4 b b 1", "9g9f", ["B*3g", "5i5h", "3g1e+"], "tactic"],
  ["切り合い(角で銀を取って取り返される)", "4k4/6g2/6s2/9/9/9/2B6/9/4K4 b - 1", "7g3c+", ["3b3c"], null],
  ["歩を取られるだけ", "4k4/9/9/9/4p4/4P4/P8/9/4K4 b - 1", "9g9f", ["5e5f"], null],
  ["ignored(最善手は飛車を逃がす)", "4k4/9/9/9/4b4/9/P8/7R1/4K4 b - 1", "9g9f", ["5e2h+"], "ignored", "2h2f"],
  ["最善手でも飛車は取られたまま(速度の局面)", "4k4/9/9/9/4b4/9/P8/7R1/4K4 b - 1", "9g9f", ["5e2h+"], null, "5i5h"],
  ["exposed(最善手は金を動かさない)", "4k4/9/9/9/4b4/9/P8/6GR1/4K4 b - 1", "3h4h", ["5e2h+"], "exposed", "9g9f"],
  ["打った駒をタダ", "4k4/9/9/9/4p4/9/9/9/4K4 b G 1", "G*5f", ["5e5f"], "moved"],
];
let ng = 0;
for (const [name, sfen, usi, pv, want, best] of cases) {
  const pos = Position.newBySFEN(sfen)!;
  const r = detectHang(pos, usi, pv, best);
  const ok = (r?.cause ?? null) === want;
  if (!ok) ng++;
  console.log(ok ? "OK" : "NG", name, "=>", r ? `${r.cause} 損${r.loss} ${hangText(r)}` : "なし");
}
process.exit(ng ? 1 : 0);
