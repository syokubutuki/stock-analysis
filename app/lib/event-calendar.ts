// ④ イベントカレンダー条件付け：曜日ではなくマクロ発表日で先行きリターンを層別する
// -------------------------------------------------------------------------------
// 曜日効果は本質的に「イベント日程のノイズの多い代理変数」にすぎない。FOMC・CPI・雇用統計・
// 日銀・SQ といった実際のイベント日で条件付けるほうが、代理より本体を直接見ることになる。
//
// conditional-forward-returns.ts の StateFn/conditionalForwardReturns をそのまま使う。
// ここでは「各営業日がどのイベントの反応日か」を判定する StateFn を組み立てるだけ。
//
// ■ 反応日の定義（時差の扱い）
// 米国イベント（FOMC/CPI/雇用統計）は日本時間の夜に出るため、日本株が反応するのは
// イベント日の【翌営業日】。米国株なら【当日】（寄り前発表や当日午後の結果を当日終値が織り込む）。
// そこで event.region と market の一致/不一致で反応日を切り替える:
//   同一市場: 反応日 = イベント日以降で最初の営業日（当日反応）
//   異市場  : 反応日 = イベント日より後で最初の営業日（翌営業日反応, オーバーナイト波及）
//
// ■ 日付データの出所（重要）
//   - 雇用統計(NFP) と SQ は暦規則で厳密生成: NFP=毎月第1金曜、メジャーSQ=3/6/9/12月の
//     第2金曜、通常SQ=毎月第2金曜。これらは正確。
//   - FOMC/CPI/日銀 は暦規則が無いため静的な日付表をハードコード。公式スケジュールに基づく
//     best-effort であり、抜け・ずれの可能性がある（要検証・更新）。反応日は「イベント日以降/
//     以後の最初の営業日」に丸めるため、休日ずれや±1日程度の誤差はノイズとして減衰し、
//     偽のエッジは作らない（検出力が落ちるだけ）。

import { PricePoint } from "./types";
import { StateFn } from "./conditional-forward-returns";
import { tseClosureReason } from "./tse-calendar";

export type Region = "US" | "JP";

export interface EventDef {
  id: string;
  label: string;
  region: Region;
  dates: string[]; // "YYYY-MM-DD"
}

// ---------------------------------------------------------------
// 暦規則ジェネレータ
// ---------------------------------------------------------------
function iso(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

// 月の第 n 週の指定曜日（weekday: 0=日..6=土）の日付。存在しなければ null。
function nthWeekday(year: number, month: number, weekday: number, n: number): string | null {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const firstDow = first.getUTCDay();
  const day = 1 + ((weekday - firstDow + 7) % 7) + (n - 1) * 7;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  return iso(year, month, day);
}

// 毎月第1金曜（米国雇用統計 NFP の通例）
function firstFridays(fromY: number, toY: number): string[] {
  const out: string[] = [];
  for (let y = fromY; y <= toY; y++) {
    for (let m = 1; m <= 12; m++) {
      const d = nthWeekday(y, m, 5, 1);
      if (d) out.push(d);
    }
  }
  return out;
}

// 毎月第2金曜（日本の株価指数オプション/先物 SQ）。quarterOnly=true でメジャーSQ（3/6/9/12月）。
function secondFridays(fromY: number, toY: number, quarterOnly: boolean): string[] {
  const out: string[] = [];
  for (let y = fromY; y <= toY; y++) {
    for (let m = 1; m <= 12; m++) {
      if (quarterOnly && ![3, 6, 9, 12].includes(m)) continue;
      const d = nthWeekday(y, m, 5, 2);
      if (d) out.push(d);
    }
  }
  return out;
}

// ---------------------------------------------------------------
// 静的な日付表（公式スケジュールに基づく best-effort。要検証・更新）
// ---------------------------------------------------------------
// FOMC は政策決定日（2日会合の2日目）。年8回。
const FOMC_DATES: string[] = [
  // 2016
  "2016-01-27", "2016-03-16", "2016-04-27", "2016-06-15", "2016-07-27", "2016-09-21", "2016-11-02", "2016-12-14",
  // 2017
  "2017-02-01", "2017-03-15", "2017-05-03", "2017-06-14", "2017-07-26", "2017-09-20", "2017-11-01", "2017-12-13",
  // 2018
  "2018-01-31", "2018-03-21", "2018-05-02", "2018-06-13", "2018-08-01", "2018-09-26", "2018-11-08", "2018-12-19",
  // 2019
  "2019-01-30", "2019-03-20", "2019-05-01", "2019-06-19", "2019-07-31", "2019-09-18", "2019-10-30", "2019-12-11",
  // 2020
  "2020-01-29", "2020-03-15", "2020-04-29", "2020-06-10", "2020-07-29", "2020-09-16", "2020-11-05", "2020-12-16",
  // 2021
  "2021-01-27", "2021-03-17", "2021-04-28", "2021-06-16", "2021-07-28", "2021-09-22", "2021-11-03", "2021-12-15",
  // 2022
  "2022-01-26", "2022-03-16", "2022-05-04", "2022-06-15", "2022-07-27", "2022-09-21", "2022-11-02", "2022-12-14",
  // 2023
  "2023-02-01", "2023-03-22", "2023-05-03", "2023-06-14", "2023-07-26", "2023-09-20", "2023-11-01", "2023-12-13",
  // 2024
  "2024-01-31", "2024-03-20", "2024-05-01", "2024-06-12", "2024-07-31", "2024-09-18", "2024-11-07", "2024-12-18",
  // 2025
  "2025-01-29", "2025-03-19", "2025-05-07", "2025-06-18", "2025-07-30", "2025-09-17", "2025-10-29", "2025-12-10",
  // 2026 (公表スケジュール, 一部暫定)
  "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
  // 2027（federalreserve.gov の公表日程を 2026-11-25 に確認。各回は直前の会合で確定するまで暫定。
  //  12月の会合は無く、最終は11月。10月の回は「Monetary Policy Strategy Meeting」と注記されている）
  "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09", "2027-07-28", "2027-09-15", "2027-10-27", "2027-11-17",
];

// 日銀 金融政策決定会合の結果公表日（2016年以降は年8回）。best-effort。
const BOJ_DATES: string[] = [
  "2016-01-29", "2016-03-15", "2016-04-28", "2016-06-16", "2016-07-29", "2016-09-21", "2016-11-01", "2016-12-20",
  "2017-01-31", "2017-03-16", "2017-04-27", "2017-06-16", "2017-07-20", "2017-09-21", "2017-10-31", "2017-12-21",
  "2018-01-23", "2018-03-09", "2018-04-27", "2018-06-15", "2018-07-31", "2018-09-19", "2018-10-31", "2018-12-20",
  "2019-01-23", "2019-03-15", "2019-04-25", "2019-06-20", "2019-07-30", "2019-09-19", "2019-10-31", "2019-12-19",
  "2020-01-21", "2020-03-16", "2020-04-27", "2020-06-16", "2020-07-15", "2020-09-17", "2020-10-29", "2020-12-18",
  "2021-01-21", "2021-03-19", "2021-04-27", "2021-06-18", "2021-07-16", "2021-09-22", "2021-10-28", "2021-12-17",
  "2022-01-18", "2022-03-18", "2022-04-28", "2022-06-17", "2022-07-21", "2022-09-22", "2022-10-28", "2022-12-20",
  "2023-01-18", "2023-03-10", "2023-04-28", "2023-06-16", "2023-07-28", "2023-09-22", "2023-10-31", "2023-12-19",
  "2024-01-23", "2024-03-19", "2024-04-26", "2024-06-14", "2024-07-31", "2024-09-20", "2024-10-31", "2024-12-19",
  "2025-01-24", "2025-03-19", "2025-05-01", "2025-06-17", "2025-07-31", "2025-09-19", "2025-10-30", "2025-12-19",
  "2026-01-23", "2026-03-19", "2026-04-28", "2026-06-16", "2026-07-29", "2026-09-18", "2026-10-30", "2026-12-18",
  // 2027（boj.or.jp の「金融政策決定会合等の日程」を 2026-11-25 に確認）
  "2027-01-22", "2027-03-18", "2027-04-28", "2027-06-11", "2027-07-22", "2027-09-22", "2027-10-29", "2027-12-17",
];

// 米国 CPI 発表日（BLS, 通常は対象月の翌月中旬）。best-effort（2018年以降）。
const CPI_DATES: string[] = [
  "2018-01-12", "2018-02-14", "2018-03-13", "2018-04-11", "2018-05-10", "2018-06-12", "2018-07-12", "2018-08-10", "2018-09-13", "2018-10-11", "2018-11-14", "2018-12-12",
  "2019-01-11", "2019-02-13", "2019-03-12", "2019-04-10", "2019-05-10", "2019-06-12", "2019-07-11", "2019-08-13", "2019-09-12", "2019-10-10", "2019-11-13", "2019-12-11",
  "2020-01-14", "2020-02-13", "2020-03-11", "2020-04-10", "2020-05-12", "2020-06-10", "2020-07-14", "2020-08-12", "2020-09-11", "2020-10-13", "2020-11-12", "2020-12-10",
  "2021-01-13", "2021-02-10", "2021-03-10", "2021-04-13", "2021-05-12", "2021-06-10", "2021-07-13", "2021-08-11", "2021-09-14", "2021-10-13", "2021-11-10", "2021-12-10",
  "2022-01-12", "2022-02-10", "2022-03-10", "2022-04-12", "2022-05-11", "2022-06-10", "2022-07-13", "2022-08-10", "2022-09-13", "2022-10-13", "2022-11-10", "2022-12-13",
  "2023-01-12", "2023-02-14", "2023-03-14", "2023-04-12", "2023-05-10", "2023-06-13", "2023-07-12", "2023-08-10", "2023-09-13", "2023-10-12", "2023-11-14", "2023-12-12",
  "2024-01-11", "2024-02-13", "2024-03-12", "2024-04-10", "2024-05-15", "2024-06-12", "2024-07-11", "2024-08-14", "2024-09-11", "2024-10-10", "2024-11-13", "2024-12-11",
  "2025-01-15", "2025-02-12", "2025-03-12", "2025-04-10", "2025-05-13", "2025-06-11", "2025-07-15", "2025-08-12", "2025-09-11", "2025-10-15", "2025-11-13", "2025-12-10",
  "2026-01-14", "2026-02-11", "2026-03-11", "2026-04-10", "2026-05-13", "2026-06-10", "2026-07-14",
  // 2026-08〜12 と 2027（bls.gov の公表日程を 2026-11-25 に確認。8〜10月は年間日程の日付で、
  //  実際にその日に出たことまでは確かめていない。11-10 は発表済みを確認。2027 は予定で、随時更新される）
  "2026-08-12", "2026-09-11", "2026-10-14", "2026-11-10", "2026-12-10",
  "2027-01-13", "2027-02-11", "2027-03-10", "2027-04-13", "2027-05-12", "2027-06-10", "2027-07-14", "2027-08-11", "2027-09-14", "2027-10-14", "2027-11-10", "2027-12-10",
];

// 米雇用統計の公表日程（bls.gov を 2026-11-25 に確認）。今後の予定の表示（upcomingEvents）だけに使う。
// 第1金曜からずれる月がある（2027-01-08・2027-10-08）。eventCatalog() の nfp は従来どおり暦規則のまま。
const NFP_OFFICIAL_DATES: string[] = [
  "2026-12-04",
  "2027-01-08", "2027-02-05", "2027-03-05", "2027-04-02", "2027-05-07", "2027-06-04", "2027-07-02", "2027-08-06", "2027-09-03", "2027-10-08", "2027-11-05", "2027-12-03",
];

// ---------------------------------------------------------------
// イベント・カタログ
// ---------------------------------------------------------------
const FROM_Y = 2015;
const TO_Y = 2026;

export function eventCatalog(): EventDef[] {
  return [
    { id: "fomc", label: "FOMC（米金融政策）", region: "US", dates: FOMC_DATES },
    { id: "cpi", label: "米CPI（消費者物価）", region: "US", dates: CPI_DATES },
    { id: "nfp", label: "米雇用統計（第1金曜）", region: "US", dates: firstFridays(FROM_Y, TO_Y) },
    { id: "boj", label: "日銀会合", region: "JP", dates: BOJ_DATES },
    { id: "sq_major", label: "メジャーSQ（四半期）", region: "JP", dates: secondFridays(FROM_Y, TO_Y, true) },
    { id: "sq_month", label: "通常SQ（毎月第2金）", region: "JP", dates: secondFridays(FROM_Y, TO_Y, false) },
  ];
}

// データ出所の説明（UI表示用）
export const EVENT_PROVENANCE: Record<string, string> = {
  fomc: "静的表（要検証）",
  cpi: "静的表・2018〜（要検証）",
  nfp: "暦規則（毎月第1金曜）",
  boj: "静的表（要検証）",
  sq_major: "暦規則（3/6/9/12月 第2金）",
  sq_month: "暦規則（毎月第2金）",
};

// ---------------------------------------------------------------
// 今後 N 日の予定（/today 層A の表示用。判定には入れない。設計書 §4.3・§12 T5）
// ---------------------------------------------------------------
// 既存の eventCatalog() / buildEventStateFn() の挙動は変えない。ここは同じ静的表と暦規則を読むだけ。
// 静的表は最終日までしか分からないので、窓が表の最終日を越えたら expired に入れる。
// 画面はそれを「予定なし」と出してはいけない（表が切れているだけで、予定が無いとは限らない）。

export interface UpcomingEvent {
  /** その表の地域の日付（YYYY-MM-DD）。FOMC は米国の日付。 */
  date: string;
  id: string;
  label: string;
  region: Region;
  /** 時差・日付の出どころの注記。無ければ null。 */
  note: string | null;
  /** table＝静的表、rule＝暦規則、tse-calendar＝東証の休場日表（tse-calendar.ts）。 */
  basis: "table" | "rule" | "tse-calendar";
}

export interface UpcomingEvents {
  items: UpcomingEvent[];
  /** 窓 [today, today+days] が表の最終日を越えている静的表。 */
  expired: { id: string; label: string; coverageEnd: string }[];
}

const RULE_NOTE = "暦の規則による目安（祝日による前倒し・変更は反映していません）";

interface UpcomingTable {
  id: string;
  label: string;
  region: Region;
  dates: readonly string[];
  note: string;
}

const UPCOMING_TABLES: readonly UpcomingTable[] = [
  { id: "fomc", label: "FOMC（米金融政策）", region: "US", dates: FOMC_DATES, note: "米国の日付。結果は日本時間の翌朝に出ます" },
  { id: "boj", label: "日銀会合（結果の公表）", region: "JP", dates: BOJ_DATES, note: "日本の日付。公表の時刻は会合ごとに違います" },
  { id: "cpi", label: "米CPI（消費者物価）", region: "US", dates: CPI_DATES, note: "米国の日付。発表は日本時間の当夜です" },
];

/** YYYY-MM-DD に n 日足す（暦日。UTC で数えるのでタイムゾーンに依存しない）。 */
function addDaysIso(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * 窓 [today, today+days]（両端を含む）にある予定。対象は FOMC・日銀・米CPI（静的表）、
 * 米雇用統計（第1金曜）・SQ（第2金曜。3/6/9/12月はメジャーSQ）（暦規則）、東証の休場日（土日は出さない）。
 *
 * @param today 東京の日付（YYYY-MM-DD）。呼び出し側が now から決める（ここでは時刻に触らない）。
 */
export function upcomingEvents(today: string, days: number): UpcomingEvents {
  const end = addDaysIso(today, Math.max(0, Math.floor(days)));
  const inWindow = (d: string) => d >= today && d <= end;
  const items: UpcomingEvent[] = [];
  const expired: UpcomingEvents["expired"] = [];

  for (const t of UPCOMING_TABLES) {
    const coverageEnd = t.dates.reduce((a, b) => (b > a ? b : a), "");
    if (coverageEnd < end) expired.push({ id: t.id, label: t.label, coverageEnd });
    for (const d of t.dates) if (inWindow(d)) items.push({ date: d, id: t.id, label: t.label, region: t.region, note: t.note, basis: "table" });
  }

  const y0 = Number(today.slice(0, 4));
  const y1 = Number(end.slice(0, 4));
  // 公表日程の表がある期間はそれを使い、表の外だけ暦規則（第1金曜）で補う。
  const nfpFrom = NFP_OFFICIAL_DATES[0];
  const nfpTo = NFP_OFFICIAL_DATES[NFP_OFFICIAL_DATES.length - 1];
  for (const d of NFP_OFFICIAL_DATES) {
    if (inWindow(d)) items.push({ date: d, id: "nfp", label: "米雇用統計", region: "US", note: "米国の日付。発表は日本時間の当夜です", basis: "table" });
  }
  for (const d of firstFridays(y0, y1)) {
    // 表の最終日と同じ月までは表が正（その月の第1金曜が表より後でも、規則で二重に出さない）。
    if (d.slice(0, 7) >= nfpFrom.slice(0, 7) && d.slice(0, 7) <= nfpTo.slice(0, 7)) continue;
    if (inWindow(d)) items.push({ date: d, id: "nfp", label: "米雇用統計", region: "US", note: `米国の日付。発表は日本時間の当夜です。${RULE_NOTE}`, basis: "rule" });
  }
  for (const d of secondFridays(y0, y1, false)) {
    if (!inWindow(d)) continue;
    const major = [3, 6, 9, 12].includes(Number(d.slice(5, 7)));
    items.push({ date: d, id: major ? "sq_major" : "sq_month", label: major ? "メジャーSQ" : "SQ", region: "JP", note: RULE_NOTE, basis: "rule" });
  }
  for (let d = today; d <= end; d = addDaysIso(d, 1)) {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    if (dow === 0 || dow === 6) continue;
    const reason = tseClosureReason(d);
    if (reason) items.push({ date: d, id: "tse_closed", label: `東証の休場日（${reason}）`, region: "JP", note: "祝日法の規則と特例の表による（臨時の休場は反映していません）", basis: "tse-calendar" });
  }

  const order = ["tse_closed", "boj", "sq_major", "sq_month", "fomc", "cpi", "nfp"];
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : order.indexOf(a.id) - order.indexOf(b.id)));
  return { items, expired };
}

// ---------------------------------------------------------------
// イベント StateFn の構築
// ---------------------------------------------------------------
// 反応日 index を求める。crossTiming=true なら「イベント日より後」、false なら「以降」で最初の営業日。
function reactionIndex(times: string[], eventDate: string, crossTiming: boolean, fromIdx: number): number {
  for (let i = fromIdx; i < times.length; i++) {
    if (crossTiming ? times[i] > eventDate : times[i] >= eventDate) return i;
  }
  return -1;
}

export interface EventStateOptions {
  market: Region; // この銘柄の市場（既定 JP）
  selected: string[]; // 表示するイベントID（優先順位はこの順）
}

// 各営業日を「どのイベントの反応日か」でラベル付けする StateFn を作る。
// 同じ営業日に複数イベントが重なる場合は selected の順で先勝ち。
export function buildEventStateFn(
  prices: PricePoint[],
  opts: EventStateOptions,
): StateFn {
  const times = prices.map((p) => p.time);
  const label = new Array<string | null>(prices.length).fill(null);
  const catalog = eventCatalog();
  const byId = new Map(catalog.map((e) => [e.id, e]));

  // selected の逆順で書き込む → 先頭が最終的に勝つ（先勝ち）
  for (let s = opts.selected.length - 1; s >= 0; s--) {
    const ev = byId.get(opts.selected[s]);
    if (!ev) continue;
    const cross = ev.region !== opts.market;
    const sortedDates = ev.dates.slice().sort();
    let ptr = 0;
    for (const d of sortedDates) {
      const idx = reactionIndex(times, d, cross, ptr);
      if (idx < 0) break;
      // 最終営業日は horizon が取れないが、集計側で除外されるのでラベルは付けてよい
      label[idx] = ev.label;
      ptr = idx; // 単調前進（次のイベントは今回以降を探す）
    }
  }

  const order = opts.selected.map((id) => byId.get(id)?.label ?? id).filter((l, i, a) => a.indexOf(l) === i);
  return {
    order,
    stateOf: (i: number) => label[i],
  };
}
