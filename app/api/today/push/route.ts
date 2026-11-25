// /today の寄り前の通知（T6）の登録・持ち高の更新・解除・テスト送信。処理は app/lib/today-push-api.ts。
import { createTodayPushHandlers } from "../../../lib/today-push-api";
import { todayPushRepository } from "../../../lib/today-push-db";
import { createWebPushSender, pushConfig } from "../../../lib/today-push-send.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handlers = createTodayPushHandlers(todayPushRepository, {
  // 記録サーバーと VAPID の鍵の両方（pushConfigFromEnv）。どちらかが無ければ configured: false と理由。
  configured: () => {
    const c = pushConfig();
    return c.ok ? { ok: true, publicKey: c.config.publicKey } : { ok: false, reason: c.reason };
  },
  sender: {
    // 環境変数は呼び出しのたびに読む（鍵の差し替え後に古い鍵で署名しない）。
    send: async (subscription, payload) => {
      const c = pushConfig();
      if (!c.ok) return { ok: false, gone: false, status: null };
      return createWebPushSender(c.config).send(subscription, payload);
    },
  },
});

export const GET = handlers.GET;
export const POST = handlers.POST;
