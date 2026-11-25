// /today の寄り前の通知（T6）の cron。本体は app/lib/today-push-cron.ts。
//
// 起動時刻（vercel.json）: "50 22 * * 0-4"（UTC）＝ 日本時間の月〜金 07:50。
//   ・米国の終値の確定: ニューヨーク 16:15（today-brief.ts の NY_SETTLED_AT）は、日本時間で
//     夏時間 05:15・冬時間 06:15。冬時間でもこれを過ぎている。
//   ・米国の休場とみなす期限: 16:15 ＋ 90分（US_CLOSED_GRACE_MINUTES）＝ 日本時間 冬時間 07:45。
//     これより前に走ると、米国の休場日の翌朝に「米国の終値が未確定」で判定不能になる。07:50 はその直後。
//   ・東証の寄り 09:00 まで約70分。通知を見て /today を開き、寄りの前に判断できる。
// Vercel Cron は時刻どおりに起動するとは限らない（Hobby は1時間の幅がありうる）。遅れても判定は
// now から決まるので嘘にはならないが、寄りの後に届くことはありうる。
//
// 認証: Authorization: Bearer ${CRON_SECRET}。CRON_SECRET が未設定なら 503 で何もしない。
// proxy.ts は /api/cron を旧ドメインのリダイレクトから外している（Cron の要求がリダイレクトされないように）。

import { getStockData } from "../../../lib/stock-data.server";
import { decisionRecordRepository } from "../../../lib/decision-record-db";
import { todayPushRepository } from "../../../lib/today-push-db";
import { createWebPushSender, cronSecret, pushConfig } from "../../../lib/today-push-send.server";
import { buildServerTodayInput, createStockMemo, TODAY_PUSH_PRICE_MAX_AGE_MS } from "../../../lib/today-server-input.server";
import { createTodayCronHandler } from "../../../lib/today-push-cron";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export const GET = (req: Request) => {
  const cfg = pushConfig();
  return createTodayCronHandler({
    // 空白だけの CRON_SECRET は未設定（cronSecretFromEnv が trim する）。
    secret: cronSecret,
    repo: todayPushRepository,
    sender: cfg.ok ? createWebPushSender(cfg.config) : null,
    unconfigured: () => (cfg.ok ? null : cfg.reason),
    makeBuildInput: (now) => {
      // 1回の実行の中で ticker ごとに1回だけ取る（所有者をまたいで共有）。古いキャッシュへ黙って落とさない。
      const stocks = createStockMemo((t) => getStockData(t, "10y", { maxAgeMs: TODAY_PUSH_PRICE_MAX_AGE_MS, noStaleFallback: true }));
      return (row) => buildServerTodayInput({
        ownerId: row.ownerId,
        snapshot: row.snapshot,
        now,
        deps: { stocks, listRecords: (owner) => decisionRecordRepository.list(owner) },
      });
    },
  })(req);
};
