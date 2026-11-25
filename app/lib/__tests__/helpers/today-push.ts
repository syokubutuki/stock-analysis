// today-push-*.test.ts 用の固定値と偽物（ネットワーク・DB に出ない）。
// 偽の repository は today-push-db.ts と同じ約束を持つ（製品の SQL は today-push-db.test.ts が PGlite で縛る）。
import { endpointHash, TODAY_PUSH_OWNERS_MAX, TodayPushFullError, TodayPushLimitError, TodayPushNotSubscribedError, type TodayPushOwnerRow, type TodayPushRepository, type TodayPushTarget } from "../../today-push-db";
import { TODAY_BRIEF_VERSION } from "../../today-types";
import { TODAY_PUSH_SUBSCRIPTIONS_MAX, type TodayPushRun, type TodayPushSnapshotInput, type TodayPushSubscriptionInput } from "../../today-push-types";
import type { TodayPushSendResult, TodayPushSender } from "../../today-push-validate";

export const OWNER_A = "00000000-0000-4000-8000-00000000000a";
export const OWNER_B = "00000000-0000-4000-8000-00000000000b";

export function sub(id = "a", host = "fcm.googleapis.com"): TodayPushSubscriptionInput {
  return {
    endpoint: `https://${host}/fcm/send/${id}`,
    keys: { p256dh: Buffer.alloc(65, 4).toString("base64url"), auth: Buffer.alloc(16, 1).toString("base64url") },
  };
}

export function snapshot(over: Partial<TodayPushSnapshotInput["baseline"]> = {}, holdings: TodayPushSnapshotInput["holdings"] = [{ ticker: "8306.T", relShares: 10 }]): TodayPushSnapshotInput {
  return {
    holdings,
    baseline: {
      version: 1, briefVersion: TODAY_BRIEF_VERSION, ackAt: "2026-11-24T22:00:00.000Z", decisionDate: "2026-11-25", holdingsKey: "",
      tickers: { "8306.T": { holding: true, lit: [] } }, volStage: "normal", corrStage: null, reviewTriggered: {}, ...over,
    },
  };
}

export type FakeRepo = Pick<TodayPushRepository, "subscribeCheck" | "status" | "subscribe" | "putSnapshot" | "unsubscribe" | "purge" | "claimTest" | "removeEndpoint" | "listSubscriptions" | "listQueue" | "countOwners" | "claimSend" | "recordRun">;

interface Snap { snapshot: TodayPushSnapshotInput; updatedAt: string; createdAt: string; lastKey: string | null; lastRun: TodayPushRun | null; lastRunAt: string | null; lastClaim: string | null }

export function fakeRepo(now: () => Date = () => new Date("2026-11-24T22:50:00.000Z"), opts: { ownersMax?: number } = {}) {
  const ownersMax = opts.ownersMax ?? TODAY_PUSH_OWNERS_MAX;
  const subs = new Map<string, Map<string, { subscription: TodayPushSubscriptionInput; createdAt: number }>>();
  const snaps = new Map<string, Snap>();
  const tests = new Map<string, number>();
  const runs: { owner: string; run: TodayPushRun; nextKey: string | null }[] = [];
  let tick = 0;
  const stamp = () => new Date(now().getTime() + tick++).toISOString();
  const status = async (owner: string) => {
    const s = snaps.get(owner);
    return {
      ownerId: owner,
      subscriptions: subs.get(owner)?.size ?? 0,
      endpointHashes: [...(subs.get(owner)?.keys() ?? [])].sort(),
      snapshot: s ? { updatedAt: s.updatedAt, holdings: s.snapshot.holdings.length, baselineDecisionDate: s.snapshot.baseline.decisionDate, baselineAckAt: s.snapshot.baseline.ackAt } : null,
      lastRun: s?.lastRun ?? null,
    };
  };
  const put = (owner: string, snapshot: TodayPushSnapshotInput) => {
    if (!subs.get(owner)?.size) return false;
    const prev = snaps.get(owner);
    const same = prev && JSON.stringify(prev.snapshot.baseline) === JSON.stringify(snapshot.baseline);
    const t = stamp();
    snaps.set(owner, { snapshot, updatedAt: t, createdAt: prev?.createdAt ?? t, lastKey: same ? prev.lastKey : null, lastRun: prev?.lastRun ?? null, lastRunAt: prev?.lastRunAt ?? null, lastClaim: prev?.lastClaim ?? null });
    return true;
  };
  const drop = (owner: string) => { if (!subs.get(owner)?.size) snaps.delete(owner); };
  const deleteEverywhere = (h: string, except: string | null) => {
    for (const [o, m] of subs) if (o !== except && m.delete(h)) drop(o);
  };
  const repo: FakeRepo = {
    status,
    async subscribeCheck(owner, endpoint) {
      const m = subs.get(owner), h = endpointHash(endpoint);
      const registered = !!m?.has(h);
      return { registered, ownerLimit: !registered && (m?.size ?? 0) >= TODAY_PUSH_SUBSCRIPTIONS_MAX, full: !snaps.has(owner) && snaps.size >= ownersMax };
    },
    async subscribe(owner, subscription, snapshot) {
      if (!snaps.has(owner) && snaps.size >= ownersMax) throw new TodayPushFullError("full");
      const m = subs.get(owner) ?? new Map();
      const h = endpointHash(subscription.endpoint);
      if (!m.has(h) && m.size >= TODAY_PUSH_SUBSCRIPTIONS_MAX) throw new TodayPushLimitError("上限");
      m.set(h, { subscription, createdAt: m.get(h)?.createdAt ?? now().getTime() });
      subs.set(owner, m);
      deleteEverywhere(h, owner);
      put(owner, snapshot);
      return status(owner);
    },
    async putSnapshot(owner, snapshot) {
      if (!put(owner, snapshot)) throw new TodayPushNotSubscribedError("未登録");
      return status(owner);
    },
    async unsubscribe(owner, endpoint) { deleteEverywhere(endpointHash(endpoint), null); return status(owner); },
    async purge(owner) { subs.delete(owner); snaps.delete(owner); return status(owner); },
    async removeEndpoint(owner, hash) { subs.get(owner)?.delete(hash); drop(owner); },
    async claimTest(owner, endpoint, intervalMs) {
      const h = endpointHash(endpoint), row = subs.get(owner)?.get(h);
      if (!row) return { ok: false, reason: "not-found" };
      const t = now().getTime(), last = tests.get(h);
      if (last !== undefined && last > t - intervalMs) return { ok: false, reason: "rate-limited" };
      tests.set(h, t);
      return { ok: true, target: { endpointHash: h, subscription: row.subscription } };
    },
    async listSubscriptions(owner): Promise<TodayPushTarget[]> {
      return [...(subs.get(owner)?.entries() ?? [])].map(([endpointHash, r]) => ({ endpointHash, subscription: r.subscription }));
    },
    async listQueue(limit): Promise<TodayPushOwnerRow[]> {
      const key = (s: Snap) => s.lastRunAt ?? s.createdAt;
      return [...snaps.entries()].filter(([o]) => subs.get(o)?.size)
        .sort(([oa, a], [ob, b]) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : oa < ob ? -1 : oa > ob ? 1 : 0)).slice(0, limit)
        .map(([ownerId, s]) => ({ ownerId, snapshot: s.snapshot, lastKey: s.lastKey, updatedAt: s.updatedAt }));
    },
    async countOwners() { return [...snaps.keys()].filter((o) => subs.get(o)?.size).length; },
    async claimSend(owner, claimKey) {
      const s = snaps.get(owner);
      if (!s || s.lastClaim === claimKey) return false;
      s.lastClaim = claimKey;
      return true;
    },
    async recordRun(owner, run, nextKey, readUpdatedAt) {
      const s = snaps.get(owner);
      runs.push({ owner, run, nextKey });
      if (!s) return;
      s.lastRun = run;
      s.lastRunAt = run.at;
      if (s.updatedAt === readUpdatedAt) s.lastKey = nextKey;
    },
  };
  return { repo, subs, snaps, runs, tests };
}

/** 偽の送信。宛先ごとの結果を決められる。送った内容を残す。 */
export function fakeSender(result: (endpoint: string) => TodayPushSendResult = () => ({ ok: true })) {
  const sent: { endpoint: string; payload: unknown }[] = [];
  const sender: TodayPushSender = {
    async send(subscription, payload) { sent.push({ endpoint: subscription.endpoint, payload }); return result(subscription.endpoint); },
  };
  return { sender, sent };
}
