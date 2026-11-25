// /today の寄り前の通知（T6）の送信の本体。web-push の sendNotification を注入して、テストから検査できるようにする
// （today-push-send.server.ts は server-only を読み込むのでテストから import できない）。
//
// 送信の直前にも宛先の許可リストを確かめる（保存済みの値も信用しない。SSRF の最後の砦）。

import { isAllowedPushEndpoint, type TodayPushSendResult, type TodayPushSender, type VapidConfig } from "./today-push-validate";
import type { TodayPushPayload, TodayPushSubscriptionInput } from "./today-push-types";

/** 通知を配信サービスに置いておく時間。寄りの判断に使う通知なので、半日を過ぎて届いても意味がない。 */
export const TODAY_PUSH_TTL_SECONDS = 12 * 60 * 60;
export const TODAY_PUSH_SEND_TIMEOUT_MS = 10_000;

export type SendNotificationFn = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  options: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL: number; urgency: "normal"; timeout: number },
) => Promise<unknown>;

export function createPushSender(vapid: VapidConfig, sendNotification: SendNotificationFn): TodayPushSender {
  return {
    async send(subscription: TodayPushSubscriptionInput, payload: TodayPushPayload): Promise<TodayPushSendResult> {
      if (!isAllowedPushEndpoint(subscription.endpoint)) return { ok: false, gone: false, status: null };
      try {
        await sendNotification(
          { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } },
          JSON.stringify(payload),
          {
            vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
            TTL: TODAY_PUSH_TTL_SECONDS,
            urgency: "normal",
            timeout: TODAY_PUSH_SEND_TIMEOUT_MS,
          },
        );
        return { ok: true };
      } catch (error) {
        const status = typeof (error as { statusCode?: unknown })?.statusCode === "number" ? (error as { statusCode: number }).statusCode : null;
        return { ok: false, gone: status === 404 || status === 410, status };
      }
    },
  };
}
