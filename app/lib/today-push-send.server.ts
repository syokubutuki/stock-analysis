import "server-only";

// /today の寄り前の通知（T6）の送信の配線。本体は today-push-sender.ts（npm の web-push を注入する）。
// 鍵は環境変数だけから読む（VAPID_PUBLIC_KEY・VAPID_PRIVATE_KEY・VAPID_SUBJECT）。ここで生成しない。
// 鍵・宛先・本文をログに出さない。

import { sendNotification } from "web-push";
import { createPushSender, type SendNotificationFn } from "./today-push-sender";
import { cronSecretFromEnv, pushConfigFromEnv, type VapidConfig } from "./today-push-validate";

export { TODAY_PUSH_TTL_SECONDS } from "./today-push-sender";

/** 記録サーバーと VAPID の鍵の両方を確かめる。 */
export function pushConfig() {
  return pushConfigFromEnv(process.env);
}

export function cronSecret() {
  return cronSecretFromEnv(process.env);
}

export function createWebPushSender(vapid: VapidConfig) {
  return createPushSender(vapid, sendNotification as unknown as SendNotificationFn);
}
