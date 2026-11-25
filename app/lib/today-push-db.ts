// /today の寄り前の通知（T6）の保存。手本は today-log-db.ts（SQL アダプタ注入・初回 CREATE TABLE）。
//
// これは履歴ではなく「現在の設定」なので、上書き・削除を持つ。削除の経路は
//   ・所有者自身の操作（unsubscribe・purge）
//   ・送信先が失効・拒否を返した宛先の掃除（removeEndpoint）
//   ・subscribe と unsubscribe で、同じ宛先が別の所有者に登録されていたときの、その行の削除（下記。所有者またぎ）
// だけ。最後の端末が消えたら、持ち高と基準（snapshot）も消す（送り先の無い持ち高をサーバーに残さない）。
//
// 所有者またぎの削除の理由: 宛先（endpoint）はそのブラウザの購読だけが持つ値で、それを提示できること自体が
// その端末を使っている証明になる。これをしないと、cookie を消して所有者が変わった端末に、前の所有者の分の
// 通知も届き続ける（前の所有者は自分の端末から宛先を消す手段を失っている）。「通知を止める」も同じ理屈で、
// cookie が変わった端末から止めても前の所有者の分まで止まるようにする（独立レビュー M4）。
//
// テスト通知の間隔は所有者と切り離し、宛先のハッシュ単位で別テーブルに持つ（unsubscribe→subscribe や
// 所有者の作り直しで間隔の制限を回避させない。L1）。
//
// cron の順番（H1）: 直近の判定が古い順。一度も判定していない所有者は、作られた時刻を「直近の判定」とみなして並べる。
//   ・打ち切られた所有者は last_run_at が古いまま残るので、翌朝は先頭に来る（回転する）。
//   ・新しく作られた行は、作られる前に判定された既存の所有者より後ろに並ぶ（作り直しで正規の利用者を押し出せない）。
//   ・「一度も判定していない所有者を常に最後」にすると、利用者が処理能力を超えたとき新しい利用者が永久に
//     処理されないので、作られた時刻で並べる。
//
// 金額の値そのものは保存しない。snapshot は相対株数と、holdingsKey を空にした基準だけ（検証は today-push-validate.ts）。
// 相対株数は匿名化ではない（today-push-types.ts 冒頭）。

import { createHash } from "node:crypto";
import { sql } from "@vercel/postgres";
import { TODAY_PUSH_SUBSCRIPTIONS_MAX, type TodayPushRun, type TodayPushSnapshotInput, type TodayPushStatus, type TodayPushSubscriptionInput } from "./today-push-types";

/** snapshot を持つ所有者の総数の上限。超えたら新規の subscribe を断る（既存の所有者の更新は通す）。 */
export const TODAY_PUSH_OWNERS_MAX = 1000;

export interface TodayPushSql { query<T>(text: string, values?: unknown[]): Promise<{ rows: T[] }> }
/** 端末の数が上限に達している。 */
export class TodayPushLimitError extends Error {}
/** 購読が1つも無い所有者の snapshot は受け付けない。 */
export class TodayPushNotSubscribedError extends Error {}
/** 全体の所有者数が上限に達している。 */
export class TodayPushFullError extends Error {}

/** endpoint の SHA-256（16進小文字）。端末は PushSubscription.endpoint を crypto.subtle.digest で同じく計算する。 */
export function endpointHash(endpoint: string): string {
  return createHash("sha256").update(endpoint, "utf8").digest("hex");
}

/** cron に渡す所有者1人ぶん。updatedAt は recordRun の楽観的な照合に使う（読んだ後に基準が変わったら last_key を書かない）。 */
export interface TodayPushOwnerRow {
  ownerId: string;
  snapshot: TodayPushSnapshotInput;
  lastKey: string | null;
  updatedAt: string;
}

export interface TodayPushTarget { endpointHash: string; subscription: TodayPushSubscriptionInput }

/** subscribe の前の確認（確認の通知を送る前に、送っても保存できない状況を弾く）。 */
export interface TodayPushSubscribeCheck {
  /** この所有者に同じ宛先が登録済み（snapshot の更新だけ。確認の通知は送り直さない）。 */
  registered: boolean;
  /** この所有者の端末が上限に達していて、新しい宛先を足せない。 */
  ownerLimit: boolean;
  /** 全体が上限に達していて、この所有者を新しく足せない。 */
  full: boolean;
}

type SnapshotRow = { snapshot: TodayPushSnapshotInput; updated_at: string; last_run: TodayPushRun | null };

export function createTodayPushRepository(adapter: TodayPushSql, now = () => new Date()) {
  let ready: Promise<void> | null = null;
  function ensure() {
    if (!ready) ready = (async () => {
      await adapter.query(`CREATE TABLE IF NOT EXISTS today_push_subscription_v1 (
        owner_id UUID NOT NULL, endpoint_hash TEXT NOT NULL, subscription JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL, last_test_at TIMESTAMPTZ, PRIMARY KEY (owner_id,endpoint_hash)
      )`);
      await adapter.query(`CREATE TABLE IF NOT EXISTS today_push_snapshot_v1 (
        owner_id UUID PRIMARY KEY, snapshot JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL,
        last_key TEXT, last_run JSONB
      )`);
      // 後から足した列（テーブルが既に作られた環境でも動くように ADD COLUMN IF NOT EXISTS）。
      await adapter.query("ALTER TABLE today_push_snapshot_v1 ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ");
      await adapter.query("ALTER TABLE today_push_snapshot_v1 ADD COLUMN IF NOT EXISTS last_run_at TIMESTAMPTZ");
      await adapter.query("ALTER TABLE today_push_snapshot_v1 ADD COLUMN IF NOT EXISTS last_claim TEXT");
      await adapter.query(`CREATE TABLE IF NOT EXISTS today_push_test_v1 (
        endpoint_hash TEXT PRIMARY KEY, last_test_at TIMESTAMPTZ NOT NULL
      )`);
    })().catch((error) => { ready = null; throw error; });
    return ready;
  }

  async function status(owner: string): Promise<Omit<TodayPushStatus, "configured" | "unconfiguredReason" | "publicKey">> {
    await ensure();
    const subs = await adapter.query<{ endpoint_hash: string }>("SELECT endpoint_hash FROM today_push_subscription_v1 WHERE owner_id=$1::uuid ORDER BY endpoint_hash", [owner]);
    const { rows } = await adapter.query<SnapshotRow>(
      `SELECT snapshot, to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at, last_run
       FROM today_push_snapshot_v1 WHERE owner_id=$1::uuid`,
      [owner],
    );
    const row = rows[0];
    return {
      ownerId: owner,
      subscriptions: subs.rows.length,
      endpointHashes: subs.rows.map((r) => r.endpoint_hash),
      snapshot: row ? {
        updatedAt: row.updated_at,
        holdings: row.snapshot.holdings.length,
        baselineDecisionDate: row.snapshot.baseline.decisionDate,
        baselineAckAt: row.snapshot.baseline.ackAt,
      } : null,
      lastRun: row?.last_run ?? null,
    };
  }

  /** snapshot を置く。購読が無ければ行を作らない（false）。基準（baseline）が変わったら last_key を消す。 */
  async function upsertSnapshot(owner: string, snapshot: TodayPushSnapshotInput): Promise<boolean> {
    const t = now().toISOString();
    const { rows } = await adapter.query<{ owner_id: string }>(
      `INSERT INTO today_push_snapshot_v1(owner_id,snapshot,updated_at,last_key,last_run,created_at)
       SELECT $1::uuid,$2::jsonb,$3::timestamptz,NULL,NULL,$3::timestamptz
       WHERE EXISTS (SELECT 1 FROM today_push_subscription_v1 WHERE owner_id=$1::uuid)
       ON CONFLICT(owner_id) DO UPDATE SET snapshot=EXCLUDED.snapshot, updated_at=EXCLUDED.updated_at,
         last_key = CASE WHEN today_push_snapshot_v1.snapshot->'baseline' = EXCLUDED.snapshot->'baseline' THEN today_push_snapshot_v1.last_key ELSE NULL END
       RETURNING owner_id`,
      [owner, JSON.stringify(snapshot), t],
    );
    return rows.length > 0;
  }

  async function dropSnapshotIfNoSubscription(owner: string) {
    await adapter.query(
      "DELETE FROM today_push_snapshot_v1 WHERE owner_id=$1::uuid AND NOT EXISTS (SELECT 1 FROM today_push_subscription_v1 WHERE owner_id=$1::uuid)",
      [owner],
    );
  }

  /** 宛先のハッシュが一致する行を、所有者をまたいで消す。購読が0件になった所有者の snapshot も消す。 */
  async function deleteEndpointEverywhere(hash: string, exceptOwner: string | null) {
    const moved = await adapter.query<{ owner_id: string }>(
      "DELETE FROM today_push_subscription_v1 WHERE endpoint_hash=$1 AND ($2::uuid IS NULL OR owner_id<>$2::uuid) RETURNING owner_id::text AS owner_id",
      [hash, exceptOwner],
    );
    for (const o of new Set(moved.rows.map((r) => r.owner_id))) await dropSnapshotIfNoSubscription(o);
  }

  async function subscribeCheck(owner: string, endpoint: string): Promise<TodayPushSubscribeCheck> {
    await ensure();
    const { rows } = await adapter.query<{ registered: boolean; owner_subs: number; has_snapshot: boolean; owners: number }>(
      `SELECT EXISTS (SELECT 1 FROM today_push_subscription_v1 WHERE owner_id=$1::uuid AND endpoint_hash=$2) AS registered,
              (SELECT count(*) FROM today_push_subscription_v1 WHERE owner_id=$1::uuid)::int AS owner_subs,
              EXISTS (SELECT 1 FROM today_push_snapshot_v1 WHERE owner_id=$1::uuid) AS has_snapshot,
              (SELECT count(*) FROM today_push_snapshot_v1)::int AS owners`,
      [owner, endpointHash(endpoint)],
    );
    const r = rows[0];
    const registered = !!r?.registered;
    return {
      registered,
      ownerLimit: !registered && Number(r?.owner_subs ?? 0) >= TODAY_PUSH_SUBSCRIPTIONS_MAX,
      full: !r?.has_snapshot && Number(r?.owners ?? 0) >= TODAY_PUSH_OWNERS_MAX,
    };
  }

  return {
    status,
    subscribeCheck,
    /**
     * 端末を登録（同じ endpoint なら鍵を更新）し、snapshot を置く。endpoint は検証済みの正規形を渡す。
     * 呼び出し側（API）が、新しい宛先なら確認の通知の配信に成功してから呼ぶ。
     * 上限を超える新しい端末は TodayPushLimitError、全体の上限に達した新しい所有者は TodayPushFullError。
     */
    async subscribe(owner: string, subscription: TodayPushSubscriptionInput, snapshot: TodayPushSnapshotInput) {
      await ensure();
      const check = await subscribeCheck(owner, subscription.endpoint);
      if (check.full) throw new TodayPushFullError("通知の登録数が上限に達しています");
      const hash = endpointHash(subscription.endpoint);
      const { rows } = await adapter.query<{ endpoint_hash: string }>(
        `INSERT INTO today_push_subscription_v1(owner_id,endpoint_hash,subscription,created_at,last_test_at)
         SELECT $1::uuid,$2,$3::jsonb,$4::timestamptz,NULL
         WHERE (SELECT count(*) FROM today_push_subscription_v1 WHERE owner_id=$1::uuid AND endpoint_hash<>$2) < $5
         ON CONFLICT(owner_id,endpoint_hash) DO UPDATE SET subscription=EXCLUDED.subscription
         RETURNING endpoint_hash`,
        [owner, hash, JSON.stringify({ endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } }), now().toISOString(), TODAY_PUSH_SUBSCRIPTIONS_MAX],
      );
      if (rows.length === 0) throw new TodayPushLimitError(`登録できる端末は ${TODAY_PUSH_SUBSCRIPTIONS_MAX} 台までです。使わない端末の通知を先に止めてください。`);
      // 同じ宛先を持つ別の所有者の行を消す（冒頭の「所有者またぎの削除の理由」）。
      await deleteEndpointEverywhere(hash, owner);
      await upsertSnapshot(owner, snapshot);
      return status(owner);
    },
    /** 持ち高と基準を置き換える。購読が無ければ TodayPushNotSubscribedError。 */
    async putSnapshot(owner: string, snapshot: TodayPushSnapshotInput) {
      await ensure();
      if (!(await upsertSnapshot(owner, snapshot))) throw new TodayPushNotSubscribedError("この所有者には通知の登録がありません。先に通知を有効にしてください。");
      return status(owner);
    },
    /**
     * 端末を外す。宛先のハッシュが一致する行を所有者をまたいで消す（宛先を示せること自体がその端末の証明。M4）。
     * 購読が0件になった所有者の snapshot も消す。応答は呼んだ所有者の状態。
     */
    async unsubscribe(owner: string, endpoint: string) {
      await ensure();
      await deleteEndpointEverywhere(endpointHash(endpoint), null);
      return status(owner);
    },
    /** この所有者の宛先・snapshot（銘柄と構成比・基準・last_key・last_run）をすべて消す。何も無くても成功。 */
    async purge(owner: string) {
      await ensure();
      await adapter.query("DELETE FROM today_push_subscription_v1 WHERE owner_id=$1::uuid", [owner]);
      await adapter.query("DELETE FROM today_push_snapshot_v1 WHERE owner_id=$1::uuid", [owner]);
      return status(owner);
    },
    /** 送信先が失効・拒否を返した宛先を消す（掃除）。最後の1つなら snapshot も消す。 */
    async removeEndpoint(owner: string, hash: string) {
      await ensure();
      await adapter.query("DELETE FROM today_push_subscription_v1 WHERE owner_id=$1::uuid AND endpoint_hash=$2", [owner, hash]);
      await dropSnapshotIfNoSubscription(owner);
    },
    /**
     * テスト通知の権利を取る（同じ宛先で intervalMs に1回。所有者をまたいで数える）。
     * 1文の条件付き UPSERT で判定と更新を行うので、同時に押しても1回しか通らない。
     */
    async claimTest(owner: string, endpoint: string, intervalMs: number): Promise<{ ok: true; target: TodayPushTarget } | { ok: false; reason: "not-found" | "rate-limited" }> {
      await ensure();
      const hash = endpointHash(endpoint);
      const sub = await adapter.query<{ subscription: TodayPushSubscriptionInput }>(
        "SELECT subscription FROM today_push_subscription_v1 WHERE owner_id=$1::uuid AND endpoint_hash=$2",
        [owner, hash],
      );
      if (!sub.rows[0]) return { ok: false, reason: "not-found" };
      const t = now();
      const { rows } = await adapter.query<{ endpoint_hash: string }>(
        `INSERT INTO today_push_test_v1(endpoint_hash,last_test_at) VALUES($1,$2::timestamptz)
         ON CONFLICT(endpoint_hash) DO UPDATE SET last_test_at=EXCLUDED.last_test_at
         WHERE today_push_test_v1.last_test_at <= $3::timestamptz
         RETURNING endpoint_hash`,
        [hash, t.toISOString(), new Date(t.getTime() - intervalMs).toISOString()],
      );
      if (!rows[0]) return { ok: false, reason: "rate-limited" };
      return { ok: true, target: { endpointHash: hash, subscription: sub.rows[0].subscription } };
    },
    async listSubscriptions(owner: string): Promise<TodayPushTarget[]> {
      await ensure();
      const { rows } = await adapter.query<{ endpoint_hash: string; subscription: TodayPushSubscriptionInput }>(
        "SELECT endpoint_hash,subscription FROM today_push_subscription_v1 WHERE owner_id=$1::uuid ORDER BY created_at,endpoint_hash",
        [owner],
      );
      return rows.map((r) => ({ endpointHash: r.endpoint_hash, subscription: r.subscription }));
    },
    /** cron 用: 端末のある所有者を、直近の判定が古い順（冒頭の「cron の順番」）に limit 人。 */
    async listQueue(limit: number): Promise<TodayPushOwnerRow[]> {
      await ensure();
      const { rows } = await adapter.query<{ owner_id: string; snapshot: TodayPushSnapshotInput; last_key: string | null; updated_at: string }>(
        `SELECT s.owner_id::text AS owner_id, s.snapshot, s.last_key, s.updated_at::text AS updated_at FROM today_push_snapshot_v1 s
         WHERE EXISTS (SELECT 1 FROM today_push_subscription_v1 p WHERE p.owner_id=s.owner_id)
         ORDER BY COALESCE(s.last_run_at, s.created_at, s.updated_at), s.owner_id LIMIT $1`,
        [limit],
      );
      return rows.map((r) => ({ ownerId: r.owner_id, snapshot: r.snapshot, lastKey: r.last_key, updatedAt: r.updated_at }));
    },
    /** cron 用: 端末のある所有者の総数（打ち切ったときの残りの人数を出す）。 */
    async countOwners(): Promise<number> {
      await ensure();
      const { rows } = await adapter.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM today_push_snapshot_v1 s
         WHERE EXISTS (SELECT 1 FROM today_push_subscription_v1 p WHERE p.owner_id=s.owner_id)`,
      );
      return Number(rows[0]?.n ?? 0);
    },
    /**
     * 送信権を取る（所有者ごと・判断日ごとに1回。M5）。cron が同じ朝に重複して起動しても、取れた方だけが送る。
     * 条件付き UPDATE なので、同時に走っても1本しか true にならない。
     */
    async claimSend(owner: string, claimKey: string): Promise<boolean> {
      await ensure();
      const { rows } = await adapter.query<{ owner_id: string }>(
        "UPDATE today_push_snapshot_v1 SET last_claim=$2 WHERE owner_id=$1::uuid AND last_claim IS DISTINCT FROM $2 RETURNING owner_id",
        [owner, claimKey],
      );
      return rows.length > 0;
    },
    /**
     * cron の結果を残す。last_run_at（順番の鍵）は常に書く。last_key は、読んだときから snapshot が置き換わって
     * いない場合だけ書く（cron の最中に「確認した」で基準が変わったら、古い基準で作った key で消した値を戻さない）。
     */
    async recordRun(owner: string, run: TodayPushRun, nextKey: string | null, readUpdatedAt: string) {
      await ensure();
      await adapter.query(
        `UPDATE today_push_snapshot_v1 SET last_run=$2::jsonb, last_run_at=$5::timestamptz,
           last_key = CASE WHEN updated_at = $4::timestamptz THEN $3 ELSE last_key END
         WHERE owner_id=$1::uuid`,
        [owner, JSON.stringify(run), nextKey, readUpdatedAt, run.at],
      );
    },
  };
}
export type TodayPushRepository = ReturnType<typeof createTodayPushRepository>;
export const todayPushRepository = createTodayPushRepository({ query: async <T>(text: string, values: unknown[] = []) => {
  const result = await sql.query(text, values);
  return { rows: result.rows as T[] };
} });
