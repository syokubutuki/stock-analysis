// event-calendar.ts の upcomingEvents（/today 層A「今後7日のイベント」）の回帰テスト。
// 既存の eventCatalog / buildEventStateFn は別のテストやパネルが使うので、ここでは「今後 N 日」だけを縛る。

import { test } from "node:test";
import assert from "node:assert/strict";
import { eventCatalog, upcomingEvents } from "../event-calendar";

const dow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();

test("upcomingEvents: 窓の両端（today と today+days）を含み、外は含まない", () => {
  // FOMC 2026-01-28（水）。窓の始まりと終わりにそれぞれ置く。
  assert.ok(upcomingEvents("2026-01-28", 7).items.some((e) => e.id === "fomc" && e.date === "2026-01-28"), "始まりの日");
  assert.ok(upcomingEvents("2026-01-21", 7).items.some((e) => e.id === "fomc" && e.date === "2026-01-28"), "終わりの日");
  assert.ok(!upcomingEvents("2026-01-20", 7).items.some((e) => e.id === "fomc"), "窓の1日外");
  assert.ok(!upcomingEvents("2026-01-29", 7).items.some((e) => e.date === "2026-01-28"), "前日は入らない");
});

test("upcomingEvents: 静的表の最終日を窓が越えたら expired に入る", () => {
  // CPI の表は 2027-12-10 まで（bls.gov の公表日程）。
  const before = upcomingEvents("2027-12-03", 7); // 窓の終わり 12-10 = 表の最終日 → 期限内
  assert.ok(!before.expired.some((x) => x.id === "cpi"));
  assert.ok(before.items.some((e) => e.id === "cpi" && e.date === "2027-12-10"));
  const after = upcomingEvents("2027-12-04", 7); // 窓の終わり 12-11 > 12-10
  const cpi = after.expired.find((x) => x.id === "cpi");
  assert.ok(cpi);
  assert.equal(cpi.coverageEnd, "2027-12-10");
  // 2026-11-25 時点: 3表とも 2027 年まであるので、期限切れは無い。
  assert.deepEqual(upcomingEvents("2026-11-25", 7).expired, []);
  // FOMC の表は 2027-11-17 まで（2027 年は 12 月の会合が無い）。先に切れるのは FOMC だけ。
  assert.deepEqual(upcomingEvents("2027-11-15", 7).expired.map((x) => x.id), ["fomc"]);
  // 2028 年に入ると FOMC・日銀・CPI の3表すべてが期限切れ。
  assert.deepEqual(upcomingEvents("2028-01-04", 7).expired.map((x) => x.id).sort(), ["boj", "cpi", "fomc"]);
});

test("upcomingEvents: 雇用統計は公表日程の表が正で、表の外だけ第1金曜。SQ は第2金曜（3/6/9/12月はメジャーSQ）", () => {
  const dec = upcomingEvents("2026-11-30", 14).items;
  const nfp = dec.filter((e) => e.id === "nfp");
  assert.deepEqual(nfp.map((e) => [e.date, e.basis]), [["2026-12-04", "table"]]);
  const sq = dec.filter((e) => e.id.startsWith("sq_"));
  assert.deepEqual(sq.map((e) => [e.date, e.id]), [["2026-12-11", "sq_major"]]);
  for (const e of sq) {
    assert.equal(dow(e.date), 5);
    assert.equal(e.basis, "rule");
    assert.ok(e.note?.includes("暦の規則による目安"));
  }
  // 2027 年 1 月の雇用統計は第1金曜（1/1）ではなく 1/8。規則の日付を二重に出さない。
  const jan = upcomingEvents("2027-01-01", 14).items;
  assert.deepEqual(jan.filter((e) => e.id === "nfp").map((e) => [e.date, e.basis]), [["2027-01-08", "table"]]);
  assert.deepEqual(jan.filter((e) => e.id.startsWith("sq_")).map((e) => [e.date, e.id]), [["2027-01-08", "sq_month"]]);
  // 2027 年 10 月も第2金曜（10/8）。10/1 は出ない。
  assert.deepEqual(upcomingEvents("2027-09-27", 14).items.filter((e) => e.id === "nfp").map((e) => e.date), ["2027-10-08"]);
  // 表の外（2028 年〜）は暦規則で、目安である旨の注記が付く。
  const y28 = upcomingEvents("2028-01-03", 7).items.filter((e) => e.id === "nfp");
  assert.deepEqual(y28.map((e) => [e.date, e.basis]), [["2028-01-07", "rule"]]);
  assert.ok(y28[0].note?.includes("暦の規則による目安"));
});

test("upcomingEvents: 東証の休場日が出て、土日は出ない", () => {
  // 2026-12-28（月）〜2027-01-05（火）: 12/31・1/1・1/2（土）・1/3（日）・1/4 は立会日。
  const items = upcomingEvents("2026-12-28", 8).items.filter((e) => e.basis === "tse-calendar");
  assert.deepEqual(items.map((e) => e.date), ["2026-12-31", "2027-01-01"]);
  for (const e of items) assert.ok(dow(e.date) !== 0 && dow(e.date) !== 6);
  assert.ok(items[1].label.includes("元日"));
  // 勤労感謝の日 2026-11-23（月）
  assert.ok(upcomingEvents("2026-11-20", 7).items.some((e) => e.id === "tse_closed" && e.date === "2026-11-23"));
});

test("upcomingEvents: 日付順に並ぶ", () => {
  for (const start of ["2026-01-01", "2026-03-10", "2026-09-14", "2026-12-07", "2027-03-08"]) {
    const items = upcomingEvents(start, 30).items;
    for (let i = 1; i < items.length; i++) assert.ok(items[i - 1].date <= items[i].date, `${start}: ${items[i - 1].date} → ${items[i].date}`);
  }
});

test("upcomingEvents: 既存の eventCatalog は変わらない（暦規則は 2026 年まで）", () => {
  const nfp = eventCatalog().find((e) => e.id === "nfp")!;
  assert.equal(nfp.dates.at(-1), "2026-12-04");
  assert.equal(nfp.dates[0], "2015-01-02");
});
