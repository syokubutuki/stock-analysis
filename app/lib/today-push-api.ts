// /api/today/push の処理（寄り前の通知 T6 の登録・持ち高の更新・解除・テスト送信）。手本は today-log-api.ts。
//   GET  … TodayPushStatus。鍵か記録サーバーが無ければ configured: false と理由（200）。
//   POST … TodayPushRequest（キー集合は完全一致）。
//            subscribe / snapshot / unsubscribe / purge → TodayPushStatus
//            test                              → { sent: true }（同じ宛先で60秒に1回まで、超えたら 429）
//          subscribe は新しい宛先なら確認の通知を送り、届いたときだけ保存する（届かなければ 400 undeliverable /
//          502 push_unavailable）。全体の上限に達していれば 503 full。
// 所有権の出所は cookie だけ。x-today-owner-scope は「保存を始めたときの所有者」の事前条件で、
// cookie と食い違えば書かない。新規発行の cookie（fresh）での書き込みは 409。
// 依存（保存・設定の有無・送信・時刻）は createTodayPushHandlers に注入する。既定の配線は route.ts。

import { NextResponse } from "next/server";
import { resolveOwner, setOwnerCookie } from "./ledger-owner";
import { decisionOwnerScope } from "./decision-records";
import { TodayPushFullError, TodayPushLimitError, TodayPushNotSubscribedError, type TodayPushRepository } from "./today-push-db";
import {
  classifyPushFailure,
  isAllowedPushEndpoint,
  TODAY_PUSH_BODY_LIMIT,
  TODAY_PUSH_TEST_INTERVAL_MS,
  validatePushSnapshot,
  validatePushSubscription,
  type TodayPushSender,
} from "./today-push-validate";
import { TODAY_PUSH_OWNER_SCOPE_HEADER, type TodayPushPayload, type TodayPushStatus } from "./today-push-types";

/** 設定の有無。ok なら購読に使う公開鍵を返す。 */
export type TodayPushConfigured = () => { ok: true; publicKey: string } | { ok: false; reason: string };

export interface TodayPushApiDeps {
  configured: TodayPushConfigured;
  sender: TodayPushSender;
  now?: () => Date;
}

export const TODAY_PUSH_TEST_PAYLOAD: TodayPushPayload = {
  kind: "test",
  title: "テスト通知",
  body: "この端末に /today の通知が届きます。",
  url: "/today",
  tag: "today-test",
};

/**
 * subscribe のときに送る確認の通知（独立レビュー H1）。配信元が 2xx を返した宛先だけを保存する。
 * 誰でも作れる所有者 ID と偽の宛先で登録を埋められないようにするため。
 */
export const TODAY_PUSH_ENABLED_PAYLOAD: TodayPushPayload = {
  kind: "test",
  title: "寄り前の通知を有効にしました",
  body: "状態が変わった朝だけ届きます",
  url: "/today",
  tag: "today-enabled",
};

type Repo = Pick<TodayPushRepository, "subscribeCheck" | "status" | "subscribe" | "putSnapshot" | "unsubscribe" | "purge" | "claimTest" | "removeEndpoint">;

export function createTodayPushHandlers(repository: Repo, deps: TodayPushApiDeps) {
  async function handle(req: Request, write: boolean) {
    let resolved: ReturnType<typeof resolveOwner>;
    try { resolved = resolveOwner(req); } catch { return NextResponse.json({ error: "所有者cookieの形式が不正です。", code: "invalid_owner" }, { status: 400, headers: { "Cache-Control": "no-store" } }); }
    const { ownerId, fresh } = resolved;
    const respond = (body: unknown, status = 200) => {
      const response = NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
      return fresh ? setOwnerCookie(response, ownerId) : response;
    };
    if (write && (fresh || req.headers.get(TODAY_PUSH_OWNER_SCOPE_HEADER) !== await decisionOwnerScope(ownerId))) {
      return respond({ error: "保存開始時の所有者と現在の所有者が異なります。再読み込みしてください。", code: "owner_changed" }, 409);
    }
    const cfg = deps.configured();
    const withConfig = (s: Omit<TodayPushStatus, "configured" | "unconfiguredReason" | "publicKey">): TodayPushStatus => ({
      configured: cfg.ok, unconfiguredReason: cfg.ok ? null : cfg.reason, publicKey: cfg.ok ? cfg.publicKey : null, ...s,
    });
    if (!cfg.ok) {
      if (!write) return respond(withConfig({ ownerId, subscriptions: 0, endpointHashes: [], snapshot: null, lastRun: null }));
      return respond({ error: `${cfg.reason}。通知は使えません。`, code: "push_unconfigured" }, 503);
    }
    try {
      if (!write) return respond(withConfig(await repository.status(ownerId)));
      const raw = await req.text();
      if (raw.length > TODAY_PUSH_BODY_LIMIT) return respond({ error: "本文の容量が上限を超えています。", code: "too_large" }, 413);
      let body: unknown;
      try { body = JSON.parse(raw); } catch { return respond({ error: "リクエスト形式が不正です。", code: "invalid" }, 400); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return respond({ error: "リクエスト形式が不正です。", code: "invalid" }, 400);
      const v = body as Record<string, unknown>;
      const keys = Object.keys(v).sort().join();
      const bad = (what: string) => respond({ error: `${what}の形式が不正です。`, code: "invalid" }, 400);

      if (v.action === "subscribe" && keys === "action,snapshot,subscription") {
        if (!validatePushSubscription(v.subscription)) return bad("通知の宛先");
        if (!validatePushSnapshot(v.snapshot)) return bad("持ち高と基準");
        const check = await repository.subscribeCheck(ownerId, v.subscription.endpoint);
        if (check.full) return respond({ error: "通知の登録数が上限に達しています", code: "full" }, 503);
        if (check.ownerLimit) throw new TodayPushLimitError("登録できる端末の上限に達しています。使わない端末の通知を先に止めてください。");
        if (!check.registered) {
          // 新しい宛先は、確認の通知が実際に届いてから保存する。既に登録済みなら送り直さない（snapshot の更新だけ）。
          const sent = await deps.sender.send(v.subscription, TODAY_PUSH_ENABLED_PAYLOAD);
          if (!sent.ok) {
            if (classifyPushFailure(sent.status) === "unavailable") {
              return respond({ error: "配信元に届きませんでした。少し待ってやり直してください", code: "push_unavailable" }, 502);
            }
            return respond({ error: "この宛先には届きませんでした", code: "undeliverable" }, 400);
          }
        }
        return respond(withConfig(await repository.subscribe(ownerId, v.subscription, v.snapshot)));
      }
      if (v.action === "snapshot" && keys === "action,snapshot") {
        if (!validatePushSnapshot(v.snapshot)) return bad("持ち高と基準");
        return respond(withConfig(await repository.putSnapshot(ownerId, v.snapshot)));
      }
      if (v.action === "unsubscribe" && keys === "action,endpoint") {
        if (!isAllowedPushEndpoint(v.endpoint)) return bad("通知の宛先");
        return respond(withConfig(await repository.unsubscribe(ownerId, v.endpoint)));
      }
      if (v.action === "purge" && keys === "action") {
        return respond(withConfig(await repository.purge(ownerId)));
      }
      if (v.action === "test" && keys === "action,endpoint") {
        if (!isAllowedPushEndpoint(v.endpoint)) return bad("通知の宛先");
        const claim = await repository.claimTest(ownerId, v.endpoint, TODAY_PUSH_TEST_INTERVAL_MS);
        if (!claim.ok) {
          if (claim.reason === "rate-limited") return respond({ error: "テスト通知は同じ端末で60秒に1回までです。", code: "rate_limited" }, 429);
          return respond({ error: "この端末は通知に登録されていません。", code: "not_subscribed" }, 404);
        }
        const result = await deps.sender.send(claim.target.subscription, TODAY_PUSH_TEST_PAYLOAD);
        if (result.ok) return respond({ sent: true });
        if (result.gone) {
          await repository.removeEndpoint(ownerId, claim.target.endpointHash);
          return respond({ error: "この端末の通知の登録は失効していました。登録を外しました。もう一度有効にしてください。", code: "gone" }, 410);
        }
        return respond({ error: "テスト通知を送れませんでした。時間をおいて試してください。", code: "send_failed" }, 502);
      }
      return respond({ error: "リクエストの形式が不正です。", code: "invalid" }, 400);
    } catch (error) {
      if (error instanceof TodayPushLimitError) return respond({ error: error.message, code: "too_many_subscriptions" }, 409);
      if (error instanceof TodayPushFullError) return respond({ error: "通知の登録数が上限に達しています", code: "full" }, 503);
      if (error instanceof TodayPushNotSubscribedError) return respond({ error: error.message, code: "not_subscribed" }, 409);
      // 接続情報・本文・宛先・DB のエラー文はログにも応答にも出さない。
      return respond({ error: "記録サーバーに接続できません。時間をおいて試してください。", code: "db_unavailable" }, 503);
    }
  }
  return { GET: (req: Request) => handle(req, false), POST: (req: Request) => handle(req, true) };
}
